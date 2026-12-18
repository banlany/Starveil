// 观看统计命令：存储、裁剪、聚合与合并都在 `stats.rs`，前端只传参数并取结果。
use crate::*;
use crate::stats as store;

#[tauri::command]
pub(crate) fn stats_migrate_legacy(content: String) -> Result<bool, String> {
    traced("stats_migrate_legacy", store::migrate_legacy(&content))
}

#[tauri::command]
pub(crate) fn stats_bump_visit(
    platform: String,
    room_id: String,
    user_name: String,
    cover: String,
    local_device_id: String,
) -> Result<(), String> {
    traced(
        "stats_bump_visit",
        store::bump_visit(&platform, &room_id, &user_name, &cover, &local_device_id),
    )
}

#[tauri::command]
pub(crate) fn stats_add_watch_time(
    platform: String,
    room_id: String,
    ms: i64,
    local_device_id: String,
) -> Result<(), String> {
    traced(
        "stats_add_watch_time",
        store::add_watch_time(&platform, &room_id, ms, &local_device_id),
    )
}

#[tauri::command]
pub(crate) fn stats_clear() -> Result<(), String> {
    traced("stats_clear", store::clear())
}

#[tauri::command]
pub(crate) fn stats_load() -> store::Stats {
    store::load_snapshot()
}

#[tauri::command]
pub(crate) fn stats_view(
    range: String,
    device_ids: Vec<String>,
    local_device_id: String,
) -> store::StatsView {
    store::stats_view(&range, device_ids, &local_device_id)
}

#[tauri::command]
pub(crate) fn stats_follow_activity(
    days: f64,
    local_device_id: String,
) -> HashMap<String, store::FollowActivity> {
    store::follow_activity(days, &local_device_id)
}

#[tauri::command]
pub(crate) fn stats_merge(
    incoming: Value,
    replace: bool,
    local_device_id: String,
) -> Result<u64, String> {
    traced(
        "stats_merge",
        store::merge_stats(&incoming, replace, &local_device_id),
    )
}
