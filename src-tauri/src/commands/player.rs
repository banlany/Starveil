// 多路画面独立窗口：桌面端为每一路画面单独开一个播放窗口。
use crate::*;

#[cfg(desktop)]
use super::login::LOGIN_BROWSER_ARGS;

#[cfg(not(target_os = "android"))]
fn player_window_label(key: &str, stream: usize) -> String {
    format!("player-{}-{}", key.replace(':', "_"), stream)
}

/// 打开某一路画面的独立播放窗口；已存在时聚焦。
#[tauri::command]
pub(crate) async fn open_player_window(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    stream: usize,
    quality: Option<usize>,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        let _ = (app, state, key, stream, quality);
        return Err("安卓暂不支持多窗口".to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        if stream == 0 {
            return Err("主画面不需要单独开窗".to_string());
        }
        let (title, quality) = {
            let sessions = state.sessions.lock().map_err(|_| "会话锁失效".to_string())?;
            let session = sessions
                .get(&key)
                .ok_or_else(|| "房间会话已失效，请重新进房".to_string())?;
            let stream_info = session
                .streams
                .get(stream - 1)
                .ok_or_else(|| "这一路画面不存在，请重新进房".to_string())?;
            let quality = quality
                .filter(|index| *index < stream_info.qualities.len())
                .unwrap_or(stream_info.default_quality);
            let room = if session.detail.user_name.trim().is_empty() {
                &session.detail.title
            } else {
                &session.detail.user_name
            };
            (format!("{} · {}", room, stream_info.label), quality)
        };
        let label = player_window_label(&key, stream);
        if let Some(existing) = app.get_webview_window(&label) {
            let _ = existing.set_focus();
            return Ok(label);
        }
        let info = PlayerWindowInfo {
            key,
            stream,
            quality,
            title: title.clone(),
        };
        if let Ok(mut map) = state.player_windows.lock() {
            map.insert(label.clone(), info);
        }
        let builder = tauri::WebviewWindowBuilder::new(
            &app,
            label.as_str(),
            tauri::WebviewUrl::App("index.html".into()),
        )
        .title(title)
        .inner_size(720.0, 440.0)
        .min_inner_size(360.0, 220.0)
        .decorations(false)
        .resizable(true);
        #[cfg(desktop)]
        let builder = builder.additional_browser_args(LOGIN_BROWSER_ARGS);
        if let Err(error) = builder.build() {
            if let Ok(mut map) = state.player_windows.lock() {
                map.remove(&label);
            }
            return Err(format!("打开播放窗口失败：{error}"));
        }
        Ok(label)
    }
}

/// 独立窗口启动时按自己的 label 取回播放参数。
#[tauri::command]
pub(crate) fn player_window_info(
    state: State<'_, AppState>,
    label: String,
) -> Result<PlayerWindowInfo, String> {
    state
        .player_windows
        .lock()
        .map_err(|_| "窗口状态锁失效".to_string())?
        .get(&label)
        .cloned()
        .ok_or_else(|| "找不到播放窗口信息".to_string())
}
