// 维护：清除本机信息、本机数据库占用与按日期清理旧数据。
use crate::*;
use crate::stats;

#[tauri::command]
pub(crate) fn data_usage() -> stats::DataUsage {
    stats::data_usage()
}

#[tauri::command]
pub(crate) fn cleanup_old_data(
    cutoff_day: String,
    dry_run: bool,
) -> Result<stats::CleanupResult, String> {
    traced("cleanup_old_data", stats::cleanup_old_data(&cutoff_day, dry_run))
}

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
