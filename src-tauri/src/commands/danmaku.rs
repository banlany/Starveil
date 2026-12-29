// 弹幕连接。
use crate::*;

use live_core::model::RoomExtra;
use live_core::DanmakuSession;
use tauri::Emitter;

/// 发送一条弹幕。只做纯文本，表情/图片/礼物弹幕不在支持范围内。
#[tauri::command]
pub(crate) async fn send_danmaku(
    state: State<'_, AppState>,
    key: String,
    text: String,
) -> Result<(), String> {
    let tag = format!("send_danmaku {key}");
    traced(&tag, send_danmaku_task(state, key, text).await)
}

/// 启动弹幕会话；`signature` / `user_id` 仅抖音使用。
#[tauri::command]
pub(crate) async fn start_danmaku(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    signature: Option<String>,
    user_id: Option<String>,
) -> Result<(), String> {
    let tag = format!("start_danmaku {key}");
    traced(
        &tag,
        start_danmaku_task(app, state, key, signature, user_id).await,
    )
}

#[tauri::command]
pub(crate) async fn stop_danmaku(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(runtime) = take_danmaku(&state) {
        tauri::async_runtime::spawn_blocking(move || stop_danmaku_runtime(runtime))
            .await
            .map_err(|error| format!("停止弹幕失败：{error}"))?;
    }
    Ok(())
}

/// 退出直播间：停弹幕线程、释放房间会话与本房间的流代理条目。
#[tauri::command]
pub(crate) async fn leave_room(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
) -> Result<(), String> {
    let key_trimmed = key.trim().to_string();
    // 主画面离开直播间时，同房间的多路画面窗口一并关掉，不然只会停在报错页上。
    let labels: Vec<String> = state
        .player_windows
        .lock()
        .ok()
        .map(|windows| {
            windows
                .iter()
                .filter(|(_, info)| info.key == key_trimmed)
                .map(|(label, _)| label.clone())
                .collect()
        })
        .unwrap_or_default();
    for label in labels {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.close();
        }
        if let Ok(mut windows) = state.player_windows.lock() {
            windows.remove(&label);
        }
    }
    let danmaku = state.danmaku.clone();
    let sessions = state.sessions.clone();
    let targets = state.proxy_targets.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let key = key.trim();
        // 只停本房间的会话：退房与进新房可能紧挨着发生。
        let runtime = danmaku.lock().ok().and_then(|mut slot| {
            if slot.as_ref().is_some_and(|item| item.key == key) {
                slot.take()
            } else {
                None
            }
        });
        if let Some(runtime) = runtime {
            stop_danmaku_runtime(runtime);
        }
        if key.is_empty() {
            return;
        }
        if let Ok(mut map) = sessions.lock() {
            map.remove(key);
        }
        let prefix = format!("{}-", key.replace(':', "_"));
        if let Ok(mut map) = targets.lock() {
            map.retain(|token, _| !token.starts_with(&prefix));
        }
    })
    .await
    .map_err(|error| format!("清理房间资源失败：{error}"))
}

async fn send_danmaku_task(
    state: State<'_, AppState>,
    key: String,
    text: String,
) -> Result<(), String> {
    let detail = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "会话锁失效".to_string())?;
        let session = sessions
            .get(&key)
            .ok_or_else(|| "房间会话已失效，请重新进房".to_string())?;
        session.detail.clone()
    };
    let core = state.core(detail.platform);
    blocking(move || core.send_danmaku(&detail, &text)).await
}

async fn start_danmaku_task(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    signature: Option<String>,
    user_id: Option<String>,
) -> Result<(), String> {
    if let Some(runtime) = take_danmaku(&state) {
        let _ = tauri::async_runtime::spawn_blocking(move || stop_danmaku_runtime(runtime)).await;
    }

    let mut detail = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "会话锁失效".to_string())?;
        sessions
            .get(&key)
            .map(|session| session.detail.clone())
            .ok_or_else(|| "房间会话已失效，请重新进房".to_string())?
    };

    // 抖音的签名只能在 JS 引擎里算，所以由前端算好传进来；其余平台用不到这两个参数。
    if let RoomExtra::Douyin {
        signature: slot_sig,
        user_id: slot_uid,
        ..
    } = &mut detail.extra
    {
        *slot_sig = signature.unwrap_or_default();
        *slot_uid = user_id.unwrap_or_default();
    }

    let session =
        DanmakuSession::start(detail.platform, &detail.extra).map_err(|error| error.to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();

    let handle = std::thread::spawn(move || {
        let mut session = session;
        while !flag.load(Ordering::Relaxed) {
            for status in session.drain_status() {
                let _ = app.emit("danmaku-status", &status);
            }
            // 每 100ms 合并成数组发送，减少 evaluateJavascript 次数。
            let messages = session.drain();
            for chunk in messages.chunks(120) {
                let _ = app.emit("danmaku-batch", chunk);
            }
            if !sleep_danmaku(&flag) {
                break;
            }
        }
        session.stop();
    });

    // 锁中毒时不能把 handle 丢掉：那会让弹幕线程脱离管理、再也无法停止。
    match state.danmaku.lock() {
        Ok(mut slot) => {
            *slot = Some(DanmakuRuntime { stop, handle, key });
            Ok(())
        }
        Err(_) => {
            stop.store(true, Ordering::Relaxed);
            let _ = handle.join();
            Err("弹幕状态锁失效".to_string())
        }
    }
}

/// 轮询间隔可中断：每 20ms 检查一次停止标记。
fn sleep_danmaku(stop: &AtomicBool) -> bool {
    for _ in 0..5 {
        if stop.load(Ordering::Relaxed) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    !stop.load(Ordering::Relaxed)
}

/// 取出当前弹幕运行时；停止动作由调用方放进阻塞线程。
pub(crate) fn take_danmaku(state: &AppState) -> Option<DanmakuRuntime> {
    state.danmaku.lock().ok().and_then(|mut slot| slot.take())
}

pub(crate) fn stop_danmaku_runtime(runtime: DanmakuRuntime) {
    runtime.stop.store(true, Ordering::Relaxed);
    let _ = runtime.handle.join();
}
