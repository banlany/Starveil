// 弹幕连接。命令名是前后端契约，移动文件不改名字。
use crate::*;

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
pub(crate) async fn leave_room(state: State<'_, AppState>, key: String) -> Result<(), String> {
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
