// 观看记录命令：读写、清空与合并都在 `history.rs`，与统计同库（stats.db）。
use crate::history as store;
use crate::*;

#[tauri::command]
pub(crate) fn history_load() -> Vec<store::HistoryEntry> {
    store::load()
}

#[tauri::command]
pub(crate) fn history_record(
    platform: String,
    room_id: String,
    title: String,
    user_name: String,
    avatar: String,
    cover: String,
    online: i64,
    area: String,
    device: String,
    watched_at: i64,
) -> Result<(), String> {
    traced(
        "history_record",
        store::record(
            &platform,
            &room_id,
            &title,
            &user_name,
            &avatar,
            &cover,
            online,
            &area,
            &device,
            watched_at,
        ),
    )
}

#[tauri::command]
pub(crate) fn history_clear() -> Result<(), String> {
    traced("history_clear", store::clear())
}

#[tauri::command]
pub(crate) fn history_merge(incoming: Value, replace: bool) -> Result<u64, String> {
    traced("history_merge", store::merge(&incoming, replace))
}
