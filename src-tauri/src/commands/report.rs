// 观看报告命令：聚合在 `report.rs`，报告页只取整份结构。
use crate::report as store;

#[tauri::command]
pub(crate) fn report_periods() -> Result<store::ReportPeriods, String> {
    store::periods()
}

#[tauri::command]
pub(crate) fn report_load(period: String) -> Result<store::Report, String> {
    store::load(&period)
}
