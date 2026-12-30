// 维护：清除本机信息（登录态、数据库、日志、GPU 模式与 WebView 浏览数据）。
use crate::*;

#[tauri::command]
pub(crate) async fn clear_local_data(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.clear_local_session();
    db::clear_all()?;
    logging::clear()?;
    // 日志记录开关恢复默认开启。
    logging::set_enabled(true);
    gpu::reset_mode();
    if let Some(window) = app.get_webview_window("main") {
        window
            .clear_all_browsing_data()
            .map_err(|error| format!("清除 WebView 数据失败：{error}"))?;
    }
    Ok(())
}
