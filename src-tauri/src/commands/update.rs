// 检查更新：GitHub 最新 Release 查询，结果交给关于页展示。
use crate::*;

#[tauri::command]
pub(crate) async fn check_update() -> Result<update::UpdateInfo, String> {
    let result = tauri::async_runtime::spawn_blocking(update::check)
        .await
        .map_err(|error| format!("检查更新任务异常：{error}"));
    traced("check_update", result.and_then(std::convert::identity))
}
