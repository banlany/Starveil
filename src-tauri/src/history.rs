//! 观看记录：最近进过的直播间，每个房间一条，按 `watched_at` 倒序；不设条数上限。
//! 与观看统计同库存于 `stats.db` 的 `history` 表，写入、清空与合并互不影响。
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;

use crate::db::{self, clamp_u64, db_error, json_num, json_text, with_db};

#[derive(Clone, Debug, Default, Serialize)]
pub(crate) struct HistoryEntry {
    pub platform: String,
    pub room_id: String,
    pub title: String,
    pub user_name: String,
    pub avatar: String,
    pub cover: String,
    pub online: u64,
    pub area: String,
    pub device: String,
    pub watched_at: u64,
}

const COLUMNS: &str =
    "platform, room_id, title, user_name, avatar, cover, online, area, device, watched_at";

/// 进房与合并共用：同一房间覆盖为较新的信息，时间戳更早的写入被忽略。
const SQL_UPSERT: &str = "INSERT INTO history (platform, room_id, title, user_name, avatar, cover, online, area, device, watched_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
ON CONFLICT(platform, room_id) DO UPDATE SET
    title = excluded.title,
    user_name = excluded.user_name,
    avatar = excluded.avatar,
    cover = excluded.cover,
    online = excluded.online,
    area = excluded.area,
    device = excluded.device,
    watched_at = excluded.watched_at
WHERE excluded.watched_at >= history.watched_at";

pub(crate) fn record(
    platform: &str,
    room_id: &str,
    title: &str,
    user_name: &str,
    avatar: &str,
    cover: &str,
    online: i64,
    area: &str,
    device: &str,
    watched_at: i64,
) -> Result<(), String> {
    let platform = platform.trim();
    let room_id = room_id.trim();
    if platform.is_empty() || room_id.is_empty() {
        return Ok(());
    }
    let entry = HistoryEntry {
        platform: platform.to_string(),
        room_id: room_id.to_string(),
        title: title.to_string(),
        user_name: user_name.to_string(),
        avatar: avatar.to_string(),
        cover: cover.to_string(),
        online: online.max(0) as u64,
        area: area.to_string(),
        device: device.to_string(),
        watched_at: watched_at.max(0) as u64,
    };
    with_db(|conn| write_entry(conn, &entry))
}

pub(crate) fn load() -> Vec<HistoryEntry> {
    with_db(|conn| load_from(conn)).unwrap_or_default()
}

/// 清空观看记录：只删 `history` 表，不动观看统计。
pub(crate) fn clear() -> Result<(), String> {
    let Some(path) = db::db_path() else {
        return Ok(());
    };
    if !path.exists() {
        return Ok(());
    }
    with_db(|conn| clear_in(conn))
}

/// 导入 / 同步观看记录：`replace` 为真时先清空本机记录再写入。
pub(crate) fn merge(incoming: &Value, replace: bool) -> Result<u64, String> {
    let Some(list) = incoming.as_array() else {
        return Ok(0);
    };
    with_db(|conn| merge_in(conn, list, replace))
}

fn clear_in(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM history", [])
        .map_err(db_error)
        .map(|_| ())
}

fn write_entry(conn: &Connection, entry: &HistoryEntry) -> Result<(), String> {
    conn.prepare_cached(SQL_UPSERT)
        .map_err(db_error)?
        .execute(params![
            entry.platform,
            entry.room_id,
            entry.title,
            entry.user_name,
            entry.avatar,
            entry.cover,
            clamp_u64(entry.online),
            entry.area,
            entry.device,
            clamp_u64(entry.watched_at)
        ])
        .map_err(db_error)
        .map(|_| ())
}

fn row_entry(row: &rusqlite::Row) -> rusqlite::Result<HistoryEntry> {
    Ok(HistoryEntry {
        platform: row.get(0)?,
        room_id: row.get(1)?,
        title: row.get(2)?,
        user_name: row.get(3)?,
        avatar: row.get(4)?,
        cover: row.get(5)?,
        online: row.get::<_, i64>(6)?.max(0) as u64,
        area: row.get(7)?,
        device: row.get(8)?,
        watched_at: row.get::<_, i64>(9)?.max(0) as u64,
    })
}

fn load_from(conn: &Connection) -> Result<Vec<HistoryEntry>, String> {
    let sql = format!(
        "SELECT {COLUMNS} FROM history ORDER BY watched_at DESC, platform ASC, room_id ASC"
    );
    let mut stmt = conn.prepare(&sql).map_err(db_error)?;
    let rows = stmt.query_map([], row_entry).map_err(db_error)?;
    let mut entries = Vec::new();
    for row in rows {
        entries.push(row.map_err(db_error)?);
    }
    Ok(entries)
}

fn read_entry(conn: &Connection, platform: &str, room_id: &str) -> Result<Option<HistoryEntry>, String> {
    let sql = format!("SELECT {COLUMNS} FROM history WHERE platform = ?1 AND room_id = ?2");
    conn.query_row(&sql, params![platform, room_id], row_entry)
        .optional()
        .map_err(db_error)
}

fn merge_in(conn: &mut Connection, incoming: &[Value], replace: bool) -> Result<u64, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    if replace {
        tx.execute("DELETE FROM history", []).map_err(db_error)?;
    }
    let mut touched = 0u64;
    for item in incoming {
        if !item.is_object() {
            continue;
        }
        let Some(entry) = parse_entry(item) else {
            continue;
        };
        let merged = match read_entry(&tx, &entry.platform, &entry.room_id)? {
            Some(base) => merge_entry(base, entry),
            None => entry,
        };
        write_entry(&tx, &merged)?;
        touched += 1;
    }
    tx.commit().map_err(db_error)?;
    Ok(touched)
}

/// 同步包与备份的字段兼容驼峰与蛇形两种写法。
fn parse_entry(item: &Value) -> Option<HistoryEntry> {
    let platform = json_text(item.get("platform")).trim().to_lowercase();
    let room_id = json_text(item.get("room_id").or_else(|| item.get("roomId")))
        .trim()
        .to_string();
    if platform.is_empty() || room_id.is_empty() {
        return None;
    }
    let user_name = pick_text(item, &["user_name", "userName"]);
    let mut title = pick_text(item, &["title"]);
    // 旧同步包的标题为空时用主播昵称兜底。
    if title.is_empty() {
        title = user_name.clone();
    }
    let online = json_num(item.get("online"));
    let watched_at = json_num(
        item.get("watched_at")
            .or_else(|| item.get("watchedAt"))
            .or_else(|| item.get("updatedAt")),
    );
    Some(HistoryEntry {
        platform,
        room_id,
        title,
        user_name,
        avatar: pick_text(item, &["avatar"]),
        cover: pick_text(item, &["cover", "face"]),
        online,
        area: pick_text(item, &["area"]),
        device: pick_text(item, &["device"]),
        watched_at,
    })
}

fn pick_text(item: &Value, keys: &[&str]) -> String {
    for key in keys {
        if let Some(value) = item.get(*key) {
            let text = json_text(Some(value));
            if !text.is_empty() {
                return text;
            }
        }
    }
    String::new()
}

/// 同一房间保留 `watched_at` 较新的一条，平手按字段内容确定胜者（两端合并结果一致）；较旧的一条只补空字段。
fn merge_entry(base: HistoryEntry, incoming: HistoryEntry) -> HistoryEntry {
    let incoming_wins = incoming.watched_at > base.watched_at
        || (incoming.watched_at == base.watched_at && history_rank(&incoming) > history_rank(&base));
    let (newer, older) = if incoming_wins {
        (incoming, base)
    } else {
        (base, incoming)
    };
    let HistoryEntry {
        platform,
        room_id,
        title: newer_title,
        user_name: newer_user,
        avatar: newer_avatar,
        cover: newer_cover,
        online: newer_online,
        area: newer_area,
        device: newer_device,
        watched_at: newer_at,
    } = newer;
    let HistoryEntry {
        title: older_title,
        user_name: older_user,
        avatar: older_avatar,
        cover: older_cover,
        online: older_online,
        area: older_area,
        device: older_device,
        watched_at: older_at,
        ..
    } = older;
    HistoryEntry {
        platform,
        room_id,
        title: first_non_empty(newer_title, older_title),
        user_name: first_non_empty(newer_user, older_user),
        avatar: first_non_empty(newer_avatar, older_avatar),
        cover: first_non_empty(newer_cover, older_cover),
        online: if newer_online > 0 {
            newer_online
        } else {
            older_online
        },
        area: first_non_empty(newer_area, older_area),
        device: first_non_empty(newer_device, older_device),
        watched_at: newer_at.max(older_at),
    }
}

fn first_non_empty(newer: String, older: String) -> String {
    if newer.is_empty() {
        older
    } else {
        newer
    }
}

/// 同一时间戳用于确定胜者的排序键，与合并方向无关。
fn history_rank(entry: &HistoryEntry) -> (&str, &str, &str, &str, &str, &str, u64) {
    (
        &entry.title,
        &entry.user_name,
        &entry.avatar,
        &entry.cover,
        &entry.area,
        &entry.device,
        entry.online,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use serde_json::json;

    fn memory_db() -> Connection {
        let mut conn = Connection::open_in_memory().expect("内存数据库");
        db::prepare_connection(&mut conn, None).expect("初始化数据表");
        conn
    }

    #[test]
    fn 观看记录按时间倒序且不设上限() {
        let conn = memory_db();
        for index in 0..2005u64 {
            let item = HistoryEntry {
                platform: "bilibili".to_string(),
                room_id: format!("r{index}"),
                title: format!("主播{index}"),
                watched_at: index + 1,
                ..Default::default()
            };
            write_entry(&conn, &item).expect("写入记录");
        }
        let list = load_from(&conn).expect("读取记录");
        assert_eq!(list.len(), 2005);
        assert_eq!(list[0].room_id, "r2004");
        assert_eq!(list[2004].room_id, "r0");
        assert!(list.windows(2).all(|pair| pair[0].watched_at >= pair[1].watched_at));
    }

    #[test]
    fn 同房间覆盖最新且忽略迟到的旧写入() {
        let conn = memory_db();
        write_entry(
            &conn,
            &HistoryEntry {
                platform: "douyin".to_string(),
                room_id: "88".to_string(),
                title: "旧标题".to_string(),
                watched_at: 100,
                ..Default::default()
            },
        )
        .expect("旧记录");
        write_entry(
            &conn,
            &HistoryEntry {
                platform: "douyin".to_string(),
                room_id: "88".to_string(),
                title: "新标题".to_string(),
                user_name: "主播".to_string(),
                online: 12,
                watched_at: 200,
                ..Default::default()
            },
        )
        .expect("新记录");
        write_entry(
            &conn,
            &HistoryEntry {
                platform: "douyin".to_string(),
                room_id: "88".to_string(),
                title: "迟到".to_string(),
                watched_at: 150,
                ..Default::default()
            },
        )
        .expect("迟到记录");
        let list = load_from(&conn).expect("读取");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "新标题");
        assert_eq!(list[0].online, 12);
        assert_eq!(list[0].watched_at, 200);
    }

    #[test]
    fn 合并保留较新记录并用较旧记录补空字段() {
        let mut conn = memory_db();
        merge_in(
            &mut conn,
            &[json!({
                "platform": "kuaishou", "roomId": "9", "userName": "主播",
                "title": "本机标题", "face": "", "updatedAt": 200000
            })],
            false,
        )
        .expect("写入本机");
        let count = merge_in(
            &mut conn,
            &[
                json!({
                    "platform": "kuaishou", "roomId": "9", "userName": "主播",
                    "title": "对端标题", "avatar": "https://img/a.jpg", "cover": "https://img/c.jpg", "area": "游戏",
                    "device": "dev-b", "watched_at": 100000
                }),
                json!({"platform": "douyu", "roomId": 2, "user_name": "斗鱼主播", "watched_at": 50}),
                json!({"platform": "", "roomId": "1"}),
                json!({"platform": "bilibili", "roomId": "3", "title": "新房间", "watched_at": 300}),
            ],
            false,
        )
        .expect("合并");
        assert_eq!(count, 3);
        let list = load_from(&conn).expect("读取");
        let ids: Vec<&str> = list.iter().map(|entry| entry.room_id.as_str()).collect();
        assert_eq!(ids, vec!["9", "3", "2"]);
        let shared = list.iter().find(|entry| entry.room_id == "9").expect("共同房间");
        assert_eq!(shared.title, "本机标题");
        assert_eq!(shared.avatar, "https://img/a.jpg");
        assert_eq!(shared.cover, "https://img/c.jpg");
        assert_eq!(shared.area, "游戏");
        assert_eq!(shared.device, "dev-b");
        assert_eq!(shared.watched_at, 200000);
        let douyu = list.iter().find(|entry| entry.room_id == "2").expect("数字房间号");
        assert_eq!(douyu.title, "斗鱼主播");

        // replace 只保留包内记录，空列表也能清空。
        merge_in(
            &mut conn,
            &[json!({"platform": "bilibili", "roomId": "5", "watched_at": 400})],
            true,
        )
        .expect("替换合并");
        let replaced = load_from(&conn).expect("读取");
        assert_eq!(replaced.len(), 1);
        assert_eq!(replaced[0].room_id, "5");
        merge_in(&mut conn, &[], true).expect("空包替换");
        assert!(load_from(&conn).expect("读取").is_empty());
    }

    #[test]
    fn 同时刻记录双向合并结果一致() {
        let a = HistoryEntry {
            platform: "bilibili".to_string(),
            room_id: "1".to_string(),
            title: "标题甲".to_string(),
            watched_at: 500,
            ..Default::default()
        };
        let b = HistoryEntry {
            platform: "bilibili".to_string(),
            room_id: "1".to_string(),
            title: "标题乙".to_string(),
            user_name: "主播".to_string(),
            watched_at: 500,
            ..Default::default()
        };
        let ab = merge_entry(a.clone(), b.clone());
        let ba = merge_entry(b, a);
        assert_eq!(ab.title, ba.title);
        assert_eq!(ab.user_name, ba.user_name);
        assert_eq!(ab.watched_at, ba.watched_at);
    }

    #[test]
    fn 清空观看记录不影响统计() {
        let conn = memory_db();
        conn.execute(
            "INSERT INTO rooms (platform, room_id, user_name, cover, visits, last_at)
             VALUES ('bilibili', '1', '主播', '', 1, 100)",
            [],
        )
        .expect("写入统计");
        write_entry(
            &conn,
            &HistoryEntry {
                platform: "bilibili".to_string(),
                room_id: "1".to_string(),
                title: "主播".to_string(),
                watched_at: 100,
                ..Default::default()
            },
        )
        .expect("写入记录");
        clear_in(&conn).expect("清空记录");
        assert!(load_from(&conn).expect("读取").is_empty());
        let rooms: i64 = conn
            .query_row("SELECT COUNT(*) FROM rooms", [], |row| row.get(0))
            .expect("统计保留");
        assert_eq!(rooms, 1);
    }
}
