//! 观看统计：落本机 `stats.db`（SQLite），按天、按设备记录时长与进房次数。
//! 数据库连接、表结构与旧 `stats.json` 导入在 `db.rs`；表结构约定见 `docs/sqlite.md`。
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use chrono::{Datelike, Duration as ChronoDuration, Local, LocalResult, NaiveDate, TimeZone, Timelike};
use rusqlite::{params, params_from_iter, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::{
    self, clamp_u64, db_error, db_path, json_num, json_text, legacy_path_for, now_ms, truthy_text,
    with_db,
};

const DAY_MS: i64 = 86_400_000;
/// 关注排序指数：10 分钟观看折算一次进房，两者同量纲后取对数压缩。
const SCORE_UNIT_MS: f64 = 600_000.0;

/// 进房：累计次数与最后访问时间，不覆盖已有的昵称、头像、封面与分区。
const SQL_UPSERT_ROOM_VISIT: &str = "INSERT INTO rooms (platform, room_id, user_name, avatar, cover, area, visits, last_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)
ON CONFLICT(platform, room_id) DO UPDATE SET
    user_name = CASE WHEN excluded.user_name <> '' THEN excluded.user_name ELSE rooms.user_name END,
    avatar = CASE WHEN excluded.avatar <> '' THEN excluded.avatar ELSE rooms.avatar END,
    cover = CASE WHEN excluded.cover <> '' THEN excluded.cover ELSE rooms.cover END,
    area = CASE WHEN excluded.area <> '' THEN excluded.area ELSE rooms.area END,
    visits = rooms.visits + 1,
    last_at = MAX(rooms.last_at, excluded.last_at)";

const SQL_UPSERT_DAILY_VISIT: &str = "INSERT INTO daily (platform, room_id, day, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, 0, 1)
ON CONFLICT(platform, room_id, day, device) DO UPDATE SET visits = daily.visits + 1";

const SQL_UPSERT_HOURLY_VISIT: &str = "INSERT INTO hourly (platform, room_id, day, hour, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, 0, 1)
ON CONFLICT(platform, room_id, day, hour, device) DO UPDATE SET visits = hourly.visits + 1";

const SQL_INSERT_SESSION: &str = "INSERT INTO sessions (platform, room_id, device, started_at, ms)
VALUES (?1, ?2, ?3, ?4, 0)";

/// 观看时长只累加到已存在的房间：统计跟随真实进房，不凭空建条目。
const SQL_ADD_ROOM_WATCH: &str = "UPDATE rooms
SET total_ms = total_ms + ?3, last_at = MAX(last_at, ?4)
WHERE platform = ?1 AND room_id = ?2";

const SQL_UPSERT_DAILY_WATCH: &str = "INSERT INTO daily (platform, room_id, day, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, 0)
ON CONFLICT(platform, room_id, day, device) DO UPDATE SET ms = daily.ms + excluded.ms";

const SQL_UPSERT_HOURLY_WATCH: &str = "INSERT INTO hourly (platform, room_id, day, hour, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)
ON CONFLICT(platform, room_id, day, hour, device) DO UPDATE SET ms = hourly.ms + excluded.ms";

/// 观看时长累计到最近一次进房开启的会话；未进房时不动。
const SQL_ADD_SESSION_WATCH: &str = "UPDATE sessions SET ms = ms + ?4
WHERE id = (
    SELECT id FROM sessions WHERE platform = ?1 AND room_id = ?2 AND device = ?3
    ORDER BY started_at DESC, id DESC LIMIT 1
)";

/// 同步/备份导入：房间累计字段取大值，昵称/头像/封面为空时保留原值。
const SQL_UPSERT_ROOM_MERGE: &str = "INSERT INTO rooms (platform, room_id, user_name, avatar, cover, total_ms, visits, last_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
ON CONFLICT(platform, room_id) DO UPDATE SET
    user_name = CASE WHEN excluded.user_name <> '' THEN excluded.user_name ELSE rooms.user_name END,
    avatar = CASE WHEN excluded.avatar <> '' THEN excluded.avatar ELSE rooms.avatar END,
    cover = CASE WHEN excluded.cover <> '' THEN excluded.cover ELSE rooms.cover END,
    total_ms = MAX(rooms.total_ms, excluded.total_ms),
    visits = MAX(rooms.visits, excluded.visits),
    last_at = MAX(rooms.last_at, excluded.last_at)";

const SQL_UPSERT_DAILY_MERGE: &str = "INSERT INTO daily (platform, room_id, day, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT(platform, room_id, day, device) DO UPDATE SET
    ms = MAX(daily.ms, excluded.ms),
    visits = MAX(daily.visits, excluded.visits)";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Stats {
    #[serde(default = "default_version")]
    v: u32,
    #[serde(default)]
    rooms: HashMap<String, RoomStats>,
}

impl Default for Stats {
    fn default() -> Self {
        Self {
            v: default_version(),
            rooms: HashMap::new(),
        }
    }
}

fn default_version() -> u32 {
    2
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct RoomStats {
    #[serde(default)]
    platform: String,
    #[serde(default)]
    room_id: String,
    #[serde(default)]
    user_name: String,
    #[serde(default)]
    avatar: String,
    #[serde(default)]
    cover: String,
    #[serde(default)]
    total_ms: u64,
    #[serde(default)]
    visits: u64,
    #[serde(default)]
    last_at: u64,
    #[serde(default)]
    daily: HashMap<String, DayStats>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct DayStats {
    #[serde(default)]
    ms: u64,
    #[serde(default)]
    visits: u64,
    #[serde(default)]
    dev: HashMap<String, DevCell>,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
struct DevCell {
    #[serde(default)]
    ms: u64,
    #[serde(default)]
    visits: u64,
}

#[derive(Debug, Serialize)]
pub(crate) struct DeviceSummary {
    id: String,
    ms: u64,
    visits: u64,
}

#[derive(Debug, Serialize)]
pub(crate) struct RoomSummary {
    platform: String,
    room_id: String,
    user_name: String,
    avatar: String,
    cover: String,
    ms: u64,
    visits: u64,
    last_at: u64,
}

/// 统计页一次读回：时间范围聚合与设备清单一起算，前端一次拿到。
#[derive(Debug, Serialize)]
pub(crate) struct StatsView {
    range: String,
    start: i64,
    total_ms: u64,
    total_visits: u64,
    active_days: usize,
    rooms: Vec<RoomSummary>,
    devices: Vec<DeviceSummary>,
    /// 请求里仍存在的设备筛选，前端据此收回已消失的选中项。
    device_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct FollowActivity {
    score: f64,
    visits: u64,
    minutes: i64,
}

/// 首次建库时把旧的 `stats.json` 全量导入：保留全部房间、日期与累计字段。
/// 旧文件保留作备份，是否已迁移由 `user_version` 判定，不会重复导入。
pub(crate) fn import_legacy(conn: &Connection, legacy_json: Option<&Path>) -> Result<(), String> {
    let Some(path) = legacy_json else {
        return Ok(());
    };
    if !path.is_file() {
        return Ok(());
    }
    let Ok(text) = fs::read_to_string(path) else {
        return Ok(());
    };
    let Ok(stats) = serde_json::from_str::<Stats>(&text) else {
        return Ok(());
    };
    for room in stats.rooms.values() {
        let platform = room.platform.trim();
        let room_id = room.room_id.trim();
        if platform.is_empty() || room_id.is_empty() {
            continue;
        }
        conn.execute(
            SQL_UPSERT_ROOM_MERGE,
            params![
                platform,
                room_id,
                room.user_name,
                room.avatar,
                room.cover,
                clamp_u64(room.total_ms),
                clamp_u64(room.visits),
                clamp_u64(room.last_at)
            ],
        )
        .map_err(db_error)?;
        for (day, bucket) in &room.daily {
            if !is_day_key(day) {
                continue;
            }
            if bucket.dev.is_empty() {
                // 缺设备归属的日汇总仍写入空设备行，不丢旧数据；统计页把它计入全部设备。
                if bucket.ms > 0 || bucket.visits > 0 {
                    conn.execute(
                        SQL_UPSERT_DAILY_MERGE,
                        params![
                            platform,
                            room_id,
                            day,
                            "",
                            clamp_u64(bucket.ms),
                            clamp_u64(bucket.visits)
                        ],
                    )
                    .map_err(db_error)?;
                }
                continue;
            }
            for (device, cell) in &bucket.dev {
                conn.execute(
                    SQL_UPSERT_DAILY_MERGE,
                    params![
                        platform,
                        room_id,
                        day,
                        device,
                        clamp_u64(cell.ms),
                        clamp_u64(cell.visits)
                    ],
                )
                .map_err(db_error)?;
            }
        }
    }
    Ok(())
}

pub(crate) fn bump_visit(
    platform: &str,
    room_id: &str,
    user_name: &str,
    avatar: &str,
    cover: &str,
    area: &str,
    local_id: &str,
) -> Result<(), String> {
    if platform.is_empty() || room_id.is_empty() {
        return Ok(());
    }
    with_db(|conn| bump_visit_in(conn, platform, room_id, user_name, avatar, cover, area, local_id))
}

fn bump_visit_in(
    conn: &mut Connection,
    platform: &str,
    room_id: &str,
    user_name: &str,
    avatar: &str,
    cover: &str,
    area: &str,
    local_id: &str,
) -> Result<(), String> {
    let now = now_ms();
    let (day, hour) = local_day_hour(now);
    let tx = conn.transaction().map_err(db_error)?;
    tx.prepare_cached(SQL_UPSERT_ROOM_VISIT)
        .map_err(db_error)?
        .execute(params![platform, room_id, user_name, avatar, cover, area, now])
        .map_err(db_error)?;
    tx.prepare_cached(SQL_UPSERT_DAILY_VISIT)
        .map_err(db_error)?
        .execute(params![platform, room_id, day, local_id])
        .map_err(db_error)?;
    tx.prepare_cached(SQL_UPSERT_HOURLY_VISIT)
        .map_err(db_error)?
        .execute(params![platform, room_id, day, hour, local_id])
        .map_err(db_error)?;
    tx.prepare_cached(SQL_INSERT_SESSION)
        .map_err(db_error)?
        .execute(params![platform, room_id, local_id, now])
        .map_err(db_error)?;
    tx.commit().map_err(db_error)
}

/// 累加一次观看时长（毫秒）。不足 1 秒的碎片不计，避免心跳把噪声写进统计。
pub(crate) fn add_watch_time(
    platform: &str,
    room_id: &str,
    ms: i64,
    local_id: &str,
) -> Result<(), String> {
    if platform.is_empty() || room_id.is_empty() || ms < 1000 {
        return Ok(());
    }
    with_db(|conn| add_watch_time_in(conn, platform, room_id, ms, local_id))
}

fn add_watch_time_in(
    conn: &mut Connection,
    platform: &str,
    room_id: &str,
    ms: i64,
    local_id: &str,
) -> Result<(), String> {
    if ms < 1000 {
        return Ok(());
    }
    let now = now_ms();
    let (day, hour) = local_day_hour(now);
    let tx = conn.transaction().map_err(db_error)?;
    let changed = tx
        .prepare_cached(SQL_ADD_ROOM_WATCH)
        .map_err(db_error)?
        .execute(params![platform, room_id, ms, now])
        .map_err(db_error)?;
    if changed == 0 {
        return Ok(());
    }
    tx.prepare_cached(SQL_UPSERT_DAILY_WATCH)
        .map_err(db_error)?
        .execute(params![platform, room_id, day, local_id, ms])
        .map_err(db_error)?;
    tx.prepare_cached(SQL_UPSERT_HOURLY_WATCH)
        .map_err(db_error)?
        .execute(params![platform, room_id, day, hour, local_id, ms])
        .map_err(db_error)?;
    tx.prepare_cached(SQL_ADD_SESSION_WATCH)
        .map_err(db_error)?
        .execute(params![platform, room_id, local_id, ms])
        .map_err(db_error)?;
    tx.commit().map_err(db_error)
}

/// 清空统计：只删统计两张表的全部行，观看记录保留；同时移除迁移后保留的旧 `stats.json`。
pub(crate) fn clear() -> Result<(), String> {
    let Some(db) = db_path() else {
        return Ok(());
    };
    let legacy = legacy_path_for(&db);
    if db.exists() {
        with_db(clear_tables_in)?;
    }
    db::remove_file(&legacy, "清理旧统计文件失败")
}

fn clear_tables_in(conn: &mut Connection) -> Result<(), String> {
    let tx = conn.transaction().map_err(db_error)?;
    tx.execute("DELETE FROM sessions", []).map_err(db_error)?;
    tx.execute("DELETE FROM hourly", []).map_err(db_error)?;
    tx.execute("DELETE FROM daily", []).map_err(db_error)?;
    tx.execute("DELETE FROM rooms", []).map_err(db_error)?;
    tx.commit().map_err(db_error)
}

pub(crate) fn load_snapshot() -> Stats {
    with_db(|conn| snapshot_of(conn)).unwrap_or_default()
}

/// 从数据库重建与旧 `stats.json` 相同的结构，供同步包、备份与局域网互同步使用。
fn snapshot_of(conn: &Connection) -> Result<Stats, String> {
    let mut stats = Stats::default();
    {
        let mut stmt = conn
            .prepare(
                "SELECT platform, room_id, user_name, avatar, cover, total_ms, visits, last_at
                 FROM rooms ORDER BY platform, room_id",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                ))
            })
            .map_err(db_error)?;
        for row in rows {
            let (platform, room_id, user_name, avatar, cover, total_ms, visits, last_at) =
                row.map_err(db_error)?;
            stats.rooms.insert(
                format!("{platform}:{room_id}"),
                RoomStats {
                    platform,
                    room_id,
                    user_name,
                    avatar,
                    cover,
                    total_ms: total_ms.max(0) as u64,
                    visits: visits.max(0) as u64,
                    last_at: last_at.max(0) as u64,
                    daily: HashMap::new(),
                },
            );
        }
    }
    {
        let mut stmt = conn
            .prepare(
                "SELECT platform, room_id, day, device, ms, visits
                 FROM daily ORDER BY platform, room_id, day, device",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                ))
            })
            .map_err(db_error)?;
        for row in rows {
            let (platform, room_id, day, device, ms, visits) = row.map_err(db_error)?;
            let Some(room) = stats.rooms.get_mut(&format!("{platform}:{room_id}")) else {
                continue;
            };
            let ms = ms.max(0) as u64;
            let visits = visits.max(0) as u64;
            let bucket = room.daily.entry(day).or_default();
            bucket.ms = bucket.ms.saturating_add(ms);
            bucket.visits = bucket.visits.saturating_add(visits);
            bucket.dev.insert(device, DevCell { ms, visits });
        }
    }
    Ok(stats)
}

fn local_datetime(timestamp_ms: i64) -> Option<chrono::DateTime<Local>> {
    match Local.timestamp_millis_opt(timestamp_ms) {
        LocalResult::Single(dt) => Some(dt),
        LocalResult::Ambiguous(first, _) => Some(first),
        LocalResult::None => None,
    }
}

/// 本地时区的「日」键，与前端屏蔽日期的写法一致。
pub(crate) fn day_key(timestamp_ms: i64) -> String {
    local_datetime(timestamp_ms)
        .map(|dt| dt.date_naive().format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

/// 本地日期与小时：进房与观看时长按本地自然日与 0–23 时归类。
fn local_day_hour(timestamp_ms: i64) -> (String, i64) {
    match local_datetime(timestamp_ms) {
        Some(dt) => (
            dt.date_naive().format("%Y-%m-%d").to_string(),
            dt.hour() as i64,
        ),
        None => (String::new(), 0),
    }
}

fn is_day_key(day: &str) -> bool {
    let bytes = day.as_bytes();
    bytes.len() == 10
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

pub(crate) fn local_midnight(date: NaiveDate) -> i64 {
    let Some(naive) = date.and_hms_opt(0, 0, 0) else {
        return 0;
    };
    match Local.from_local_datetime(&naive) {
        LocalResult::Single(dt) => dt.timestamp_millis(),
        LocalResult::Ambiguous(first, second) => first.timestamp_millis().min(second.timestamp_millis()),
        LocalResult::None => Local.from_utc_datetime(&naive).timestamp_millis(),
    }
}

/// 时间范围的起点（本地零点）：week 按周一起算，all 返回 0 表示不过滤。
fn range_start(range: &str, now: i64) -> i64 {
    let Some(dt) = local_datetime(now) else {
        return 0;
    };
    let date = dt.date_naive();
    match range {
        "week" => {
            let offset = date.weekday().num_days_from_monday() as i64;
            local_midnight(date - ChronoDuration::days(offset))
        }
        "month" => NaiveDate::from_ymd_opt(date.year(), date.month(), 1)
            .map(local_midnight)
            .unwrap_or(0),
        "year" => NaiveDate::from_ymd_opt(date.year(), 1, 1)
            .map(local_midnight)
            .unwrap_or(0),
        _ => 0,
    }
}

fn empty_view(range: &str, local_id: &str, now: i64) -> StatsView {
    StatsView {
        range: range.to_string(),
        start: range_start(range, now),
        total_ms: 0,
        total_visits: 0,
        active_days: 0,
        rooms: Vec::new(),
        devices: vec![DeviceSummary {
            id: local_id.to_string(),
            ms: 0,
            visits: 0,
        }],
        device_ids: Vec::new(),
    }
}

/// 统计页查询：设备清单、筛选后仍有效的设备、当前时间范围的聚合一次返回。
pub(crate) fn stats_view(range: &str, device_ids: Vec<String>, local_id: &str) -> StatsView {
    let now = now_ms();
    with_db(|conn| view_of(conn, range, device_ids, local_id, now))
        .unwrap_or_else(|_| empty_view(range, local_id, now))
}

fn view_of(
    conn: &Connection,
    range: &str,
    device_ids: Vec<String>,
    local_id: &str,
    now: i64,
) -> Result<StatsView, String> {
    let start = range_start(range, now);
    let start_day = if start != 0 { day_key(start) } else { String::new() };
    let mut found: HashMap<String, (u64, u64)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT device, SUM(ms), SUM(visits) FROM daily
                 WHERE device <> '' AND day >= ?1
                 GROUP BY device",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map(params![start_day], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })
            .map_err(db_error)?;
        for row in rows {
            let (id, ms, visits) = row.map_err(db_error)?;
            found.insert(id, (ms.max(0) as u64, visits.max(0) as u64));
        }
    }
    // 本机设备即使没数据也出现在列表里，方便单独选中查看。
    if !found.contains_key(local_id) {
        found.insert(local_id.to_string(), (0, 0));
    }
    let mut devices: Vec<DeviceSummary> = found
        .into_iter()
        .map(|(id, (ms, visits))| DeviceSummary { id, ms, visits })
        .collect();
    devices.sort_by(|a, b| {
        b.ms.cmp(&a.ms).then_with(|| {
            if a.id == local_id {
                std::cmp::Ordering::Less
            } else if b.id == local_id {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Equal
            }
        })
    });
    let available: HashSet<&str> = devices.iter().map(|device| device.id.as_str()).collect();
    let device_ids: Vec<String> = device_ids
        .into_iter()
        .filter(|id| available.contains(id.as_str()))
        .collect();

    let mut sql = String::from(
        "SELECT r.platform, r.room_id, r.user_name, r.avatar, r.cover, r.last_at, SUM(d.ms), SUM(d.visits)
         FROM daily d JOIN rooms r ON r.platform = d.platform AND r.room_id = d.room_id
         WHERE d.day >= ?",
    );
    // 全部范围传空串：day 受 CHECK 约束为 10 位日期文本，日键字典序恒大于空串。
    let mut bind: Vec<String> = vec![start_day.clone()];
    if !device_ids.is_empty() {
        sql.push_str(" AND d.device IN (");
        sql.push_str(&vec!["?"; device_ids.len()].join(","));
        sql.push(')');
        bind.extend(device_ids.iter().cloned());
    }
    sql.push_str(" GROUP BY r.platform, r.room_id HAVING SUM(d.ms) > 0 OR SUM(d.visits) > 0");
    sql.push_str(" ORDER BY SUM(d.ms) DESC, SUM(d.visits) DESC, r.platform, r.room_id");
    let mut rooms = Vec::new();
    let mut total_ms = 0u64;
    let mut total_visits = 0u64;
    {
        let mut stmt = conn.prepare(&sql).map_err(db_error)?;
        let rows = stmt
            .query_map(params_from_iter(bind.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                ))
            })
            .map_err(db_error)?;
        for row in rows {
            let (platform, room_id, user_name, avatar, cover, last_at, ms, visits) =
                row.map_err(db_error)?;
            let ms = ms.max(0) as u64;
            let visits = visits.max(0) as u64;
            total_ms = total_ms.saturating_add(ms);
            total_visits = total_visits.saturating_add(visits);
            rooms.push(RoomSummary {
                platform,
                room_id,
                user_name,
                avatar,
                cover,
                ms,
                visits,
                last_at: last_at.max(0) as u64,
            });
        }
    }

    let mut active_sql = String::from(
        "SELECT COUNT(DISTINCT day) FROM daily WHERE day >= ? AND (ms > 0 OR visits > 0)",
    );
    let mut active_bind: Vec<String> = vec![start_day.clone()];
    if !device_ids.is_empty() {
        active_sql.push_str(" AND device IN (");
        active_sql.push_str(&vec!["?"; device_ids.len()].join(","));
        active_sql.push(')');
        active_bind.extend(device_ids.iter().cloned());
    }
    let active_days: i64 = conn
        .query_row(&active_sql, params_from_iter(active_bind.iter()), |row| row.get(0))
        .map_err(db_error)?;

    Ok(StatsView {
        range: range.to_string(),
        start,
        total_ms,
        total_visits,
        active_days: active_days.max(0) as usize,
        rooms,
        devices,
        device_ids,
    })
}

/// 最近 `days` 天每个房间的活动指数，只算本机设备；`days <= 0` 表示本机全部记录。
pub(crate) fn follow_activity(days: f64, local_id: &str) -> HashMap<String, FollowActivity> {
    let now = now_ms();
    with_db(|conn| activity_of(conn, days, local_id, now)).unwrap_or_default()
}

fn activity_of(
    conn: &Connection,
    days: f64,
    local_id: &str,
    now: i64,
) -> Result<HashMap<String, FollowActivity>, String> {
    let window_days = if days.is_finite() { days.floor() as i64 } else { 0 };
    let cutoff = if window_days > 0 {
        now.saturating_sub(window_days.saturating_mul(DAY_MS))
    } else {
        0
    };
    let cutoff_day = if cutoff != 0 {
        day_key(cutoff)
    } else {
        String::new()
    };
    let mut stmt = conn
        .prepare(
            "SELECT platform, room_id, SUM(ms), SUM(visits) FROM daily
             WHERE device = ?1 AND day >= ?2
             GROUP BY platform, room_id HAVING SUM(ms) > 0 OR SUM(visits) > 0",
        )
        .map_err(db_error)?;
    let rows = stmt
        .query_map(params![local_id, cutoff_day], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })
        .map_err(db_error)?;
    let mut result = HashMap::new();
    for row in rows {
        let (platform, room_id, ms, visits) = row.map_err(db_error)?;
        let ms = ms.max(0) as u64;
        let visits = visits.max(0) as u64;
        let units = visits as f64 + ms as f64 / SCORE_UNIT_MS;
        result.insert(
            format!("{platform}:{room_id}"),
            FollowActivity {
                score: units.max(0.0).ln_1p(),
                visits,
                minutes: (ms as f64 / 60_000.0).round() as i64,
            },
        );
    }
    Ok(result)
}

fn valid_stats(incoming: &Value) -> bool {
    incoming
        .as_object()
        .and_then(|object| object.get("rooms"))
        .is_some_and(Value::is_object)
}

/// 把同步包/备份里的统计合并进数据库：同房间、同天、同设备取较大值。
fn merge_into_db(conn: &mut Connection, incoming: &Value, replace: bool) -> Result<u64, String> {
    let Some(rooms) = incoming
        .as_object()
        .and_then(|object| object.get("rooms"))
        .and_then(Value::as_object)
    else {
        return Ok(0);
    };
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    if replace {
        tx.execute("DELETE FROM sessions", []).map_err(db_error)?;
        tx.execute("DELETE FROM hourly", []).map_err(db_error)?;
        tx.execute("DELETE FROM daily", []).map_err(db_error)?;
        tx.execute("DELETE FROM rooms", []).map_err(db_error)?;
    }
    let mut touched = 0u64;
    for entry in rooms.values() {
        if !entry.is_object() {
            continue;
        }
        let platform = truthy_text(entry.get("platform")).trim().to_string();
        let room_id = match entry.get("room_id") {
            Some(Value::Null) | None => String::new(),
            value => json_text(value).trim().to_string(),
        };
        if platform.is_empty() || room_id.is_empty() {
            continue;
        }
        tx.prepare_cached(SQL_UPSERT_ROOM_MERGE)
            .map_err(db_error)?
            .execute(params![
                platform,
                room_id,
                truthy_text(entry.get("user_name")),
                truthy_text(entry.get("avatar")),
                truthy_text(entry.get("cover")),
                clamp_u64(json_num(entry.get("total_ms"))),
                clamp_u64(json_num(entry.get("visits"))),
                clamp_u64(json_num(entry.get("last_at")))
            ])
            .map_err(db_error)?;
        if let Some(days) = entry.get("daily").and_then(Value::as_object) {
            for (day, value) in days {
                if !is_day_key(day) || !value.is_object() {
                    continue;
                }
                let Some(devs) = value.get("dev").and_then(Value::as_object) else {
                    continue;
                };
                for (device, cell) in devs {
                    if device.is_empty() {
                        continue;
                    }
                    tx.prepare_cached(SQL_UPSERT_DAILY_MERGE)
                        .map_err(db_error)?
                        .execute(params![
                            platform,
                            room_id,
                            day,
                            device,
                            clamp_u64(json_num(cell.get("ms"))),
                            clamp_u64(json_num(cell.get("visits")))
                        ])
                        .map_err(db_error)?;
                }
            }
        }
        touched += 1;
    }
    tx.commit().map_err(db_error)?;
    Ok(touched)
}

/// 导入/同步观看统计：`replace` 为 true 时先清空本机统计，再写入包内统计。
pub(crate) fn merge_stats(incoming: &Value, replace: bool) -> Result<u64, String> {
    if !valid_stats(incoming) {
        return Ok(0);
    }
    with_db(|conn| merge_into_db(conn, incoming, replace))
}

/// 局域网互同步：把对端统计并入本机，返回合并后的完整统计与本机主播数（供对端再并回去）。
pub(crate) fn merge_incoming(incoming: &Value) -> Result<(Stats, usize), String> {
    if !valid_stats(incoming) {
        return Err("观看统计缺少 rooms 对象".to_string());
    }
    with_db(|conn| {
        merge_into_db(conn, incoming, false)?;
        let stats = snapshot_of(conn)?;
        let rooms = stats.rooms.len();
        Ok((stats, rooms))
    })
}

/// 把对端互同步返回的统计并回本机，返回合并后本机的主播总数。
pub(crate) fn merge_back(incoming: &Value) -> Result<usize, String> {
    if !valid_stats(incoming) {
        return Err("观看统计缺少 rooms 对象".to_string());
    }
    with_db(|conn| {
        merge_into_db(conn, incoming, false)?;
        conn.query_row("SELECT COUNT(*) FROM rooms", [], |row| row.get::<_, i64>(0))
            .map(|count| count.max(0) as usize)
            .map_err(db_error)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    use crate::db::{open_connection, prepare_connection};

    fn memory_db() -> Connection {
        let mut conn = Connection::open_in_memory().expect("内存数据库");
        prepare_connection(&mut conn, None).expect("初始化统计表");
        conn
    }

    fn db_with(stats: &Value) -> Connection {
        let mut conn = memory_db();
        merge_into_db(&mut conn, stats, false).expect("写入种子统计");
        conn
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "starveil-stats-{tag}-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("创建临时目录");
        dir
    }

    #[test]
    fn day_key_formats_local_date() {
        let noon = Local
            .with_ymd_and_hms(2026, 12, 18, 12, 0, 0)
            .single()
            .expect("本地时间");
        let key = day_key(noon.timestamp_millis());
        assert_eq!(key, "2026-12-18");
        assert!(is_day_key(&key));
        // 非法日键与前端正则判断一致。
        assert!(!is_day_key("2026/12/19"));
        assert!(!is_day_key("20261219"));
        assert!(!is_day_key(""));
    }

    #[test]
    fn 迁移旧json保留全部历史且只导入一次() {
        let dir = temp_dir("migrate");
        let db_path = dir.join("stats.db");
        let legacy = dir.join("stats.json");
        let legacy_json = json!({
            "v": 2,
            "rooms": {
                "bilibili:1": {
                    "platform": "bilibili", "room_id": "1", "user_name": "旧主播", "cover": "https://img/1.jpg",
                    "total_ms": 999999, "visits": 123, "last_at": 111,
                    "daily": {
                        "2020-01-01": { "ms": 1000, "visits": 1, "dev": { "dev-a": { "ms": 1000, "visits": 1 } } },
                        "bad-day": { "ms": 9999, "visits": 9, "dev": { "dev-a": { "ms": 9999, "visits": 9 } } }
                    }
                }
            }
        });
        fs::write(&legacy, legacy_json.to_string()).expect("写旧统计");

        let snapshot =
            snapshot_of(&open_connection(&db_path, Some(&legacy)).expect("首次打开")).expect("快照");
        let room = snapshot.rooms.get("bilibili:1").expect("房间迁移");
        assert_eq!(room.total_ms, 999999);
        assert_eq!(room.visits, 123);
        assert_eq!(room.daily.get("2020-01-01").expect("旧日期保留").dev["dev-a"].ms, 1000);
        assert!(!room.daily.contains_key("bad-day"));
        assert!(legacy.is_file(), "旧文件保留作备份");

        // 再打开已建库的文件时不再导入，即使旧文件内容已被改掉。
        fs::write(
            &legacy,
            json!({"v": 2, "rooms": {"douyu:2": {"platform": "douyu", "room_id": "2", "visits": 7}}})
                .to_string(),
        )
        .expect("改写旧统计");
        let again =
            snapshot_of(&open_connection(&db_path, Some(&legacy)).expect("再次打开")).expect("快照");
        assert!(!again.rooms.contains_key("douyu:2"));
        assert_eq!(again.rooms.get("bilibili:1").expect("原数据仍在").visits, 123);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 不再按天数或房间数裁剪历史() {
        let mut rooms = serde_json::Map::new();
        for index in 0..350 {
            let id = index.to_string();
            rooms.insert(
                format!("bilibili:{id}"),
                json!({
                    "platform": "bilibili", "room_id": id, "user_name": format!("主播{id}"), "cover": "",
                    "total_ms": 1000, "visits": 1, "last_at": index,
                    "daily": { "2024-01-01": { "dev": { "dev-a": { "ms": 1000, "visits": 1 } } } }
                }),
            );
        }
        let mut conn = memory_db();
        merge_into_db(&mut conn, &json!({ "rooms": rooms }), false).expect("写入历史");
        bump_visit_in(&mut conn, "bilibili", "0", "", "", "", "", "dev-a").expect("进房");
        add_watch_time_in(&mut conn, "bilibili", "0", 1000, "dev-a").expect("观看时长");
        let snapshot = snapshot_of(&conn).expect("快照");
        assert_eq!(snapshot.rooms.len(), 350);
        assert!(snapshot.rooms.values().all(|room| room.daily.contains_key("2024-01-01")));
    }

    #[test]
    fn 进房与观看时长按日按设备累计() {
        let mut conn = memory_db();
        bump_visit_in(
            &mut conn,
            "douyin",
            "88",
            "主播甲",
            "https://img/avatar.jpg",
            "https://img/a.jpg",
            "游戏",
            "dev-a",
        )
        .expect("进房");
        bump_visit_in(&mut conn, "douyin", "88", "", "", "", "", "dev-a").expect("再次进房");
        bump_visit_in(&mut conn, "douyin", "88", "", "", "", "", "dev-b").expect("另一台设备");
        add_watch_time_in(&mut conn, "douyin", "88", 1500, "dev-a").expect("时长");
        add_watch_time_in(&mut conn, "douyin", "88", 900, "dev-a").expect("碎片时长忽略");
        add_watch_time_in(&mut conn, "douyin", "unknown", 5000, "dev-a").expect("未进房不建条目");

        let snapshot = snapshot_of(&conn).expect("快照");
        assert_eq!(snapshot.rooms.len(), 1);
        let room = snapshot.rooms.get("douyin:88").expect("房间");
        assert_eq!(room.user_name, "主播甲");
        assert_eq!(room.avatar, "https://img/avatar.jpg");
        assert_eq!(room.cover, "https://img/a.jpg");
        assert_eq!(room.visits, 3);
        assert_eq!(room.total_ms, 1500);
        let bucket = room.daily.get(&day_key(now_ms())).expect("当日桶");
        assert_eq!(bucket.ms, 1500);
        assert_eq!(bucket.visits, 3);
        assert_eq!(bucket.dev["dev-a"].ms, 1500);
        assert_eq!(bucket.dev["dev-a"].visits, 2);
        assert_eq!(bucket.dev["dev-b"].visits, 1);
    }

    #[test]
    fn 进房与观看写入分区小时与会话() {
        let mut conn = memory_db();
        bump_visit_in(&mut conn, "douyin", "88", "主播甲", "", "", "游戏", "dev-a").expect("进房");
        add_watch_time_in(&mut conn, "douyin", "88", 1500, "dev-a").expect("时长1");
        add_watch_time_in(&mut conn, "douyin", "88", 2500, "dev-a").expect("时长2");
        // 第二次进房开启新会话，后续时长记到新会话。
        bump_visit_in(&mut conn, "douyin", "88", "", "", "", "", "dev-a").expect("再次进房");
        add_watch_time_in(&mut conn, "douyin", "88", 5000, "dev-a").expect("时长3");

        let area: String = conn
            .query_row(
                "SELECT area FROM rooms WHERE platform = 'douyin' AND room_id = '88'",
                [],
                |row| row.get(0),
            )
            .expect("分区");
        assert_eq!(area, "游戏", "空分区不覆盖已有分区");
        let (hourly_ms, hourly_visits): (i64, i64) = conn
            .query_row(
                "SELECT COALESCE(SUM(ms), 0), COALESCE(SUM(visits), 0) FROM hourly
                 WHERE platform = 'douyin' AND room_id = '88' AND device = 'dev-a'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("小时统计");
        assert_eq!((hourly_ms, hourly_visits), (9000, 2));
        let sessions: Vec<i64> = conn
            .prepare("SELECT ms FROM sessions WHERE platform = 'douyin' AND room_id = '88' ORDER BY id")
            .expect("查询会话")
            .query_map([], |row| row.get(0))
            .expect("遍历会话")
            .map(|row| row.expect("会话时长"))
            .collect();
        assert_eq!(sessions, vec![4000, 5000]);
    }

    #[test]
    fn 清空统计只清统计表并保留观看记录() {
        let dir = temp_dir("clear");
        let db = dir.join("stats.db");
        let legacy = dir.join("stats.json");
        {
            let mut conn = open_connection(&db, Some(&legacy)).expect("打开");
            bump_visit_in(&mut conn, "kuaishou", "9", "主播", "", "", "", "dev-a").expect("进房");
            add_watch_time_in(&mut conn, "kuaishou", "9", 2000, "dev-a").expect("时长");
            conn.execute(
                "INSERT INTO history (platform, room_id, title, watched_at)
                 VALUES ('kuaishou', '9', '主播', 100)",
                [],
            )
            .expect("写观看记录");
        }
        fs::write(&legacy, "{}").expect("写旧统计");
        {
            let mut conn = open_connection(&db, Some(&legacy)).expect("打开");
            clear_tables_in(&mut conn).expect("清空");
        }
        db::remove_file(&legacy, "清理旧统计文件失败").expect("删旧统计");
        assert!(db.exists(), "数据库文件保留");
        assert!(!legacy.exists(), "旧统计文件删除");
        let conn = open_connection(&db, Some(&legacy)).expect("重新打开");
        let snapshot = snapshot_of(&conn).expect("快照");
        assert!(snapshot.rooms.is_empty());
        for table in ["hourly", "sessions"] {
            let count: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))
                .expect("统计子表");
            assert_eq!(count, 0, "{table} 随统计一起清空");
        }
        let history_rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM history", [], |row| row.get(0))
            .expect("观看记录保留");
        assert_eq!(history_rows, 1);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn merge_bundle_takes_max() {
        let existing = json!({
            "v": 2,
            "rooms": {
                "bilibili:1": {
                    "platform": "bilibili", "room_id": "1", "user_name": "旧名", "cover": "",
                    "total_ms": 5000, "visits": 3, "last_at": 100,
                    "daily": {
                        "2026-12-18": { "ms": 5000, "visits": 2, "dev": { "dev-local": { "ms": 5000, "visits": 2 } } }
                    }
                }
            }
        });
        let incoming = json!({
            "v": 2,
            "rooms": {
                "bilibili:1": {
                    "platform": "bilibili", "room_id": "1", "user_name": "新名", "cover": "https://img/1.jpg",
                    "total_ms": 3000, "visits": 5, "last_at": 90,
                    "daily": {
                        "2026-12-18": { "ms": 3000, "visits": 4, "dev": { "dev-local": { "ms": 3000, "visits": 4 } } },
                        "2026-12-19": { "ms": 1000, "visits": 1 },
                        "bad-day": { "ms": 9999, "visits": 9 }
                    }
                }
            }
        });
        let mut conn = db_with(&existing);
        assert_eq!(merge_into_db(&mut conn, &incoming, false).expect("合并"), 1);
        let snapshot = snapshot_of(&conn).expect("快照");
        let entry = snapshot.rooms.get("bilibili:1").expect("房间");
        assert_eq!(entry.user_name, "新名");
        assert_eq!(entry.cover, "https://img/1.jpg");
        assert_eq!(entry.total_ms, 5000);
        assert_eq!(entry.visits, 5);
        assert_eq!(entry.last_at, 100);
        let bucket = entry.daily.get("2026-12-18").expect("当日");
        assert_eq!(bucket.dev.len(), 1);
        assert_eq!(bucket.dev["dev-local"].ms, 5000);
        assert_eq!(bucket.dev["dev-local"].visits, 4);
        assert_eq!(bucket.visits, 4);
        assert_eq!(bucket.ms, 5000);
        assert!(!entry.daily.contains_key("bad-day"));
        assert!(!entry.daily.contains_key("2026-12-19"));
    }

    #[test]
    fn replace_merge_uses_only_incoming() {
        let incoming = json!({
            "rooms": {
                "douyu:2": {
                    "platform": "douyu", "room_id": 2, "user_name": "主播",
                    "daily": {
                        "2026-12-18": { "ms": 8000, "visits": 1, "dev": { "dev-a": { "ms": 8000, "visits": 1 } } }
                    },
                    "total_ms": 8000, "visits": 1, "last_at": 50
                }
            }
        });
        let existing = json!({
            "rooms": {
                "bilibili:1": {
                    "platform": "bilibili", "room_id": "1", "user_name": "主播1",
                    "daily": { "2026-12-18": { "dev": { "dev-a": { "ms": 1000, "visits": 1 } } } }
                }
            }
        });
        let mut conn = db_with(&existing);
        assert_eq!(merge_into_db(&mut conn, &incoming, true).expect("替换合并"), 1);
        let snapshot = snapshot_of(&conn).expect("快照");
        assert!(!snapshot.rooms.contains_key("bilibili:1"));
        let entry = snapshot.rooms.get("douyu:2").expect("房间");
        assert_eq!(entry.room_id, "2");
        assert_eq!(entry.daily["2026-12-18"].dev["dev-a"].ms, 8000);
    }

    #[test]
    fn view_filters_range_device_and_sorts() {
        let now = Local
            .with_ymd_and_hms(2026, 12, 18, 12, 0, 0)
            .single()
            .expect("本地时间")
            .timestamp_millis();
        let today = "2026-12-18";
        let old_day = "2026-10-01";
        let seed = json!({
            "rooms": {
                "bilibili:1": {
                    "platform": "bilibili", "room_id": "1", "user_name": "主播1", "cover": "", "last_at": 10,
                    "daily": {
                        today: { "dev": { "dev-local": { "ms": 600000, "visits": 3 }, "dev-other": { "ms": 4200, "visits": 2 } } },
                        old_day: { "dev": { "dev-local": { "ms": 5000, "visits": 1 } } }
                    }
                },
                "bilibili:2": {
                    "platform": "bilibili", "room_id": "2", "user_name": "主播2", "cover": "", "last_at": 20,
                    "daily": { today: { "dev": { "dev-local": { "ms": 7000, "visits": 1 } } } }
                }
            }
        });
        let conn = db_with(&seed);
        let view = view_of(&conn, "month", Vec::new(), "dev-local", now).expect("月视图");
        assert_eq!(view.total_ms, 611200);
        assert_eq!(view.total_visits, 6);
        assert_eq!(view.active_days, 1);
        assert_eq!(view.rooms.len(), 2);
        assert_eq!(view.rooms[0].room_id, "1");
        assert_eq!(view.devices.len(), 2);
        assert_eq!(view.devices[0].id, "dev-local");
        assert_eq!(view.devices[0].ms, 607000);
        assert_eq!(view.devices[1].ms, 4200);

        // 只选其他设备：只累加选中的设备。
        let view = view_of(
            &conn,
            "all",
            vec!["dev-other".to_string(), "ghost".to_string()],
            "dev-local",
            now,
        )
        .expect("全部视图");
        assert_eq!(view.device_ids, vec!["dev-other".to_string()]);
        assert_eq!(view.total_ms, 4200);
        assert_eq!(view.rooms.len(), 1);
        assert_eq!(view.rooms[0].room_id, "1");
    }

    #[test]
    fn follow_activity_scores_local_device_only() {
        let now = Local
            .with_ymd_and_hms(2026, 12, 18, 12, 0, 0)
            .single()
            .expect("本地时间")
            .timestamp_millis();
        let today = day_key(now);
        let seed = json!({
            "rooms": {
                "bilibili:1": {
                    "platform": "bilibili", "room_id": "1", "user_name": "主播1", "cover": "", "last_at": 1,
                    "daily": { today.clone(): { "dev": { "dev-local": { "ms": 600000, "visits": 3 }, "dev-other": { "ms": 4200, "visits": 2 } } } }
                },
                "bilibili:2": {
                    "platform": "bilibili", "room_id": "2", "user_name": "主播2", "cover": "", "last_at": 1,
                    "daily": { today: { "dev": { "dev-other": { "ms": 1000, "visits": 1 } } } }
                }
            }
        });
        let conn = db_with(&seed);
        let map = activity_of(&conn, 7.0, "dev-local", now).expect("活动指数");
        let first = map.get("bilibili:1").expect("主播1");
        assert_eq!(first.visits, 3);
        assert_eq!(first.minutes, 10);
        assert!((first.score - 4.0f64.ln_1p()).abs() < 1e-9);
        assert!(!map.contains_key("bilibili:2"));
    }

    #[test]
    fn mutual_merge_keeps_both_devices_on_both_sides() {
        let day_a = json!({
            "v": 2,
            "rooms": {
                "bilibili:1": {
                    "platform": "bilibili", "room_id": "1", "user_name": "主播1", "cover": "",
                    "total_ms": 60000, "visits": 2, "last_at": 100,
                    "daily": { "2026-12-18": { "ms": 60000, "visits": 2, "dev": { "dev-a": { "ms": 60000, "visits": 2 } } } }
                },
                "bilibili:2": {
                    "platform": "bilibili", "room_id": "2", "user_name": "主播2", "cover": "",
                    "total_ms": 30000, "visits": 1, "last_at": 90,
                    "daily": { "2026-12-18": { "ms": 30000, "visits": 1, "dev": { "dev-a": { "ms": 30000, "visits": 1 } } } }
                }
            }
        });
        let day_b = json!({
            "v": 2,
            "rooms": {
                "bilibili:1": {
                    "platform": "bilibili", "room_id": "1", "user_name": "主播1", "cover": "",
                    "total_ms": 120000, "visits": 3, "last_at": 200,
                    "daily": { "2026-12-18": { "ms": 120000, "visits": 3, "dev": { "dev-b": { "ms": 120000, "visits": 3 } } } }
                },
                "douyu:3": {
                    "platform": "douyu", "room_id": "3", "user_name": "主播3", "cover": "",
                    "total_ms": 50000, "visits": 1, "last_at": 80,
                    "daily": { "2026-12-18": { "ms": 50000, "visits": 1, "dev": { "dev-b": { "ms": 50000, "visits": 1 } } } }
                }
            }
        });
        let mut conn_a = db_with(&day_a);
        let mut conn_b = db_with(&day_b);
        // 对端（B）先并入 A 的统计，再把合并结果发回 A 并回。
        merge_into_db(&mut conn_b, &day_a, false).expect("B 并入 A");
        let snap_b = snapshot_of(&conn_b).expect("B 快照");
        let reply = serde_json::to_value(&snap_b).expect("序列化合并结果");
        merge_into_db(&mut conn_a, &reply, false).expect("A 并入 B");
        let snap_a = snapshot_of(&conn_a).expect("A 快照");
        for merged in [&snap_b, &snap_a] {
            assert_eq!(merged.rooms.len(), 3);
            assert!(merged.rooms.contains_key("bilibili:2"));
            assert!(merged.rooms.contains_key("douyu:3"));
            let shared = merged.rooms.get("bilibili:1").expect("共同房间");
            let bucket = shared.daily.get("2026-12-18").expect("同一天");
            let dev = &bucket.dev;
            assert_eq!(dev["dev-a"].ms, 60000);
            assert_eq!(dev["dev-a"].visits, 2);
            assert_eq!(dev["dev-b"].ms, 120000);
            assert_eq!(dev["dev-b"].visits, 3);
            assert_eq!(bucket.ms, 180000);
            assert_eq!(bucket.visits, 5);
        }
    }
}
