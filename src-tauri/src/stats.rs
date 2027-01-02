//! 观看统计：落本机 `stats.db`（SQLite），按天、按设备记录时长与进房次数。
//! 数据库连接、表结构与旧 `stats.json` 导入在 `db.rs`；表结构约定见 `docs/sqlite.md`。
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use chrono::{Datelike, Duration as ChronoDuration, Local, LocalResult, NaiveDate, TimeZone, Timelike};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Transaction, TransactionBehavior};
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

/// 进房一次：对应分区次数 +1，空分区不建行。
const SQL_UPSERT_AREA_VISIT: &str = "INSERT INTO areas (platform, area, total_ms, visits, last_at)
VALUES (?1, ?2, 0, 1, ?3)
ON CONFLICT(platform, area) DO UPDATE SET
    visits = areas.visits + 1,
    last_at = MAX(areas.last_at, excluded.last_at)";

const SQL_UPSERT_AREA_DAILY_VISIT: &str = "INSERT INTO area_daily (platform, area, day, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, 0, 1)
ON CONFLICT(platform, area, day, device) DO UPDATE SET visits = area_daily.visits + 1";

const SQL_UPSERT_DAILY_VISIT: &str = "INSERT INTO daily (platform, room_id, day, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, 0, 1)
ON CONFLICT(platform, room_id, day, device) DO UPDATE SET visits = daily.visits + 1";

const SQL_UPSERT_HOURLY_VISIT: &str = "INSERT INTO hourly (platform, room_id, day, hour, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, 0, 1)
ON CONFLICT(platform, room_id, day, hour, device) DO UPDATE SET visits = hourly.visits + 1";

/// 同一毫秒重复进房只算一次会话；落在相同自然键上时保留已有分区。
const SQL_INSERT_SESSION: &str = "INSERT INTO sessions (platform, room_id, device, started_at, ms, area)
VALUES (?1, ?2, ?3, ?4, 0, ?5)
ON CONFLICT(platform, room_id, device, started_at) DO UPDATE SET
    area = CASE WHEN excluded.area <> '' THEN excluded.area ELSE sessions.area END";

const SQL_SESSION_AREA: &str = "SELECT area FROM sessions
WHERE platform = ?1 AND room_id = ?2 AND device = ?3
ORDER BY started_at DESC LIMIT 1";

const SQL_ROOM_AREA: &str =
    "SELECT area FROM rooms WHERE platform = ?1 AND room_id = ?2";

/// 观看时长只累加到已存在的房间：统计跟随真实进房，不凭空建条目。
const SQL_ADD_ROOM_WATCH: &str = "UPDATE rooms
SET total_ms = total_ms + ?3, last_at = MAX(last_at, ?4)
WHERE platform = ?1 AND room_id = ?2";

/// 观看时长累计到会话所属分区；空分区时不写。
const SQL_ADD_AREA_WATCH: &str = "INSERT INTO areas (platform, area, total_ms, visits, last_at)
VALUES (?1, ?2, ?3, 0, ?4)
ON CONFLICT(platform, area) DO UPDATE SET
    total_ms = areas.total_ms + excluded.total_ms,
    last_at = MAX(areas.last_at, excluded.last_at)";

const SQL_UPSERT_AREA_DAILY_WATCH: &str = "INSERT INTO area_daily (platform, area, day, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, 0)
ON CONFLICT(platform, area, day, device) DO UPDATE SET ms = area_daily.ms + excluded.ms";

const SQL_UPSERT_DAILY_WATCH: &str = "INSERT INTO daily (platform, room_id, day, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, 0)
ON CONFLICT(platform, room_id, day, device) DO UPDATE SET ms = daily.ms + excluded.ms";

const SQL_UPSERT_HOURLY_WATCH: &str = "INSERT INTO hourly (platform, room_id, day, hour, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)
ON CONFLICT(platform, room_id, day, hour, device) DO UPDATE SET ms = hourly.ms + excluded.ms";

/// 观看时长累计到最近一次进房开启的会话；未进房时不动。
const SQL_ADD_SESSION_WATCH: &str = "UPDATE sessions SET ms = ms + ?4
WHERE platform = ?1 AND room_id = ?2 AND device = ?3
  AND started_at = (
      SELECT MAX(started_at) FROM sessions WHERE platform = ?1 AND room_id = ?2 AND device = ?3
  )";

/// 同步/备份导入：房间累计字段取大值，昵称/头像/封面/分区为空时保留原值。
/// 房间资料字段合并：非空优先，两边都非空时按 `last_at` 新者优先，
/// `last_at` 相同取字典序较大值，保证两端互相同步后落到同一份资料。
const SQL_UPSERT_ROOM_MERGE: &str = "INSERT INTO rooms (platform, room_id, user_name, avatar, cover, area, total_ms, visits, last_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
ON CONFLICT(platform, room_id) DO UPDATE SET
    user_name = CASE
        WHEN excluded.user_name = '' THEN rooms.user_name
        WHEN rooms.user_name = '' THEN excluded.user_name
        WHEN excluded.last_at > rooms.last_at THEN excluded.user_name
        WHEN excluded.last_at < rooms.last_at THEN rooms.user_name
        WHEN excluded.user_name > rooms.user_name THEN excluded.user_name
        ELSE rooms.user_name END,
    avatar = CASE
        WHEN excluded.avatar = '' THEN rooms.avatar
        WHEN rooms.avatar = '' THEN excluded.avatar
        WHEN excluded.last_at > rooms.last_at THEN excluded.avatar
        WHEN excluded.last_at < rooms.last_at THEN rooms.avatar
        WHEN excluded.avatar > rooms.avatar THEN excluded.avatar
        ELSE rooms.avatar END,
    cover = CASE
        WHEN excluded.cover = '' THEN rooms.cover
        WHEN rooms.cover = '' THEN excluded.cover
        WHEN excluded.last_at > rooms.last_at THEN excluded.cover
        WHEN excluded.last_at < rooms.last_at THEN rooms.cover
        WHEN excluded.cover > rooms.cover THEN excluded.cover
        ELSE rooms.cover END,
    area = CASE
        WHEN excluded.area = '' THEN rooms.area
        WHEN rooms.area = '' THEN excluded.area
        WHEN excluded.last_at > rooms.last_at THEN excluded.area
        WHEN excluded.last_at < rooms.last_at THEN rooms.area
        WHEN excluded.area > rooms.area THEN excluded.area
        ELSE rooms.area END,
    total_ms = MAX(rooms.total_ms, excluded.total_ms),
    visits = MAX(rooms.visits, excluded.visits),
    last_at = MAX(rooms.last_at, excluded.last_at)";

const SQL_UPSERT_DAILY_MERGE: &str = "INSERT INTO daily (platform, room_id, day, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT(platform, room_id, day, device) DO UPDATE SET
    ms = MAX(daily.ms, excluded.ms),
    visits = MAX(daily.visits, excluded.visits)";

/// 同步/备份导入：分区累计取大值，日明细同格取大值。
const SQL_UPSERT_AREA_MERGE: &str = "INSERT INTO areas (platform, area, total_ms, visits, last_at)
VALUES (?1, ?2, ?3, ?4, ?5)
ON CONFLICT(platform, area) DO UPDATE SET
    total_ms = MAX(areas.total_ms, excluded.total_ms),
    visits = MAX(areas.visits, excluded.visits),
    last_at = MAX(areas.last_at, excluded.last_at)";

const SQL_UPSERT_AREA_DAILY_MERGE: &str = "INSERT INTO area_daily (platform, area, day, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT(platform, area, day, device) DO UPDATE SET
    ms = MAX(area_daily.ms, excluded.ms),
    visits = MAX(area_daily.visits, excluded.visits)";

/// 同步/备份导入：小时统计同格取大值，会话按时长取大值。
const SQL_UPSERT_HOURLY_MERGE: &str = "INSERT INTO hourly (platform, room_id, day, hour, device, ms, visits)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
ON CONFLICT(platform, room_id, day, hour, device) DO UPDATE SET
    ms = MAX(hourly.ms, excluded.ms),
    visits = MAX(hourly.visits, excluded.visits)";

/// 会话合并：时长取大值；分区非空优先，两边都非空取字典序较大值，保证双向合并结果一致。
const SQL_UPSERT_SESSION_MERGE: &str = "INSERT INTO sessions (platform, room_id, device, started_at, ms, area)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT(platform, room_id, device, started_at) DO UPDATE SET
    ms = MAX(sessions.ms, excluded.ms),
    area = CASE
        WHEN excluded.area = '' THEN sessions.area
        WHEN sessions.area = '' THEN excluded.area
        WHEN excluded.area > sessions.area THEN excluded.area
        ELSE sessions.area END";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Stats {
    #[serde(default = "default_version")]
    v: u32,
    #[serde(default)]
    rooms: HashMap<String, RoomStats>,
    #[serde(default)]
    areas: HashMap<String, AreaStats>,
    #[serde(default)]
    hourly: Vec<HourlyStats>,
    #[serde(default)]
    sessions: Vec<SessionStats>,
}

impl Default for Stats {
    fn default() -> Self {
        Self {
            v: default_version(),
            rooms: HashMap::new(),
            areas: HashMap::new(),
            hourly: Vec::new(),
            sessions: Vec::new(),
        }
    }
}

fn default_version() -> u32 {
    3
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
    area: String,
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
struct AreaStats {
    #[serde(default)]
    platform: String,
    #[serde(default)]
    area: String,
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
struct HourlyStats {
    #[serde(default)]
    platform: String,
    #[serde(default)]
    room_id: String,
    #[serde(default)]
    day: String,
    #[serde(default)]
    hour: u32,
    #[serde(default)]
    device: String,
    #[serde(default)]
    ms: u64,
    #[serde(default)]
    visits: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct SessionStats {
    #[serde(default)]
    platform: String,
    #[serde(default)]
    room_id: String,
    #[serde(default)]
    device: String,
    #[serde(default)]
    started_at: u64,
    #[serde(default)]
    ms: u64,
    #[serde(default)]
    area: String,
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
                room.area,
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

/// 旧数据没有逐次分区快照：按房间当前分区把已有日明细统一回填到分区表。
pub(crate) fn backfill_areas(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM area_daily", []).map_err(db_error)?;
    conn.execute("DELETE FROM areas", []).map_err(db_error)?;
    conn.execute(
        "INSERT INTO areas (platform, area, total_ms, visits, last_at)
         SELECT r.platform, r.area, COALESCE(SUM(d.ms), 0), COALESCE(SUM(d.visits), 0), MAX(r.last_at)
         FROM daily d JOIN rooms r ON r.platform = d.platform AND r.room_id = d.room_id
         WHERE r.area <> ''
         GROUP BY r.platform, r.area",
        [],
    )
    .map_err(db_error)?;
    conn.execute(
        "INSERT INTO area_daily (platform, area, day, device, ms, visits)
         SELECT r.platform, r.area, d.day, d.device, SUM(d.ms), SUM(d.visits)
         FROM daily d JOIN rooms r ON r.platform = d.platform AND r.room_id = d.room_id
         WHERE r.area <> ''
         GROUP BY r.platform, r.area, d.day, d.device",
        [],
    )
    .map_err(db_error)?;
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
    // 取生效分区：本次没带分区时沿用房间已有分区，本次进房也记到该分区。
    let area: String = tx
        .prepare_cached(SQL_ROOM_AREA)
        .map_err(db_error)?
        .query_row(params![platform, room_id], |row| row.get(0))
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
        .execute(params![platform, room_id, local_id, now, area])
        .map_err(db_error)?;
    if !area.is_empty() {
        tx.prepare_cached(SQL_UPSERT_AREA_VISIT)
            .map_err(db_error)?
            .execute(params![platform, area, now])
            .map_err(db_error)?;
        tx.prepare_cached(SQL_UPSERT_AREA_DAILY_VISIT)
            .map_err(db_error)?
            .execute(params![platform, area, day, local_id])
            .map_err(db_error)?;
    }
    tx.commit().map_err(db_error)?;
    crate::report::invalidate();
    Ok(())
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
    // 时长归到最近一次会话所属分区；旧会话没分区时回退房间当前分区。
    let mut area: String = tx
        .prepare_cached(SQL_SESSION_AREA)
        .map_err(db_error)?
        .query_row(params![platform, room_id, local_id], |row| row.get(0))
        .optional()
        .map_err(db_error)?
        .unwrap_or_default();
    if area.is_empty() {
        area = tx
            .prepare_cached(SQL_ROOM_AREA)
            .map_err(db_error)?
            .query_row(params![platform, room_id], |row| row.get(0))
            .map_err(db_error)?;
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
    if !area.is_empty() {
        tx.prepare_cached(SQL_ADD_AREA_WATCH)
            .map_err(db_error)?
            .execute(params![platform, area, ms, now])
            .map_err(db_error)?;
        tx.prepare_cached(SQL_UPSERT_AREA_DAILY_WATCH)
            .map_err(db_error)?
            .execute(params![platform, area, day, local_id, ms])
            .map_err(db_error)?;
    }
    tx.commit().map_err(db_error)?;
    crate::report::invalidate();
    Ok(())
}

/// 清空统计：删除统计各表全部行，观看记录保留；同时移除迁移后保留的旧 `stats.json`。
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
    tx.execute("DELETE FROM area_daily", []).map_err(db_error)?;
    tx.execute("DELETE FROM areas", []).map_err(db_error)?;
    tx.commit().map_err(db_error)?;
    // 清空后回收数据文件占用的空间，并把 WAL 截回 0 字节。
    conn.execute_batch("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")
        .map_err(db_error)?;
    crate::report::invalidate();
    Ok(())
}

/// 本机数据库占用：文件大小（含 WAL）、观看记录条数与统计日期范围。
#[derive(Debug, Default, Serialize)]
pub(crate) struct DataUsage {
    db_bytes: u64,
    wal_bytes: u64,
    history_count: u64,
    first_day: String,
    last_day: String,
}

/// 按截止日期清理旧数据时各表的删除条数；`rooms`、`areas` 是随明细清空而移除的行数。
#[derive(Debug, Default, Serialize)]
pub(crate) struct CleanupCounts {
    history: u64,
    daily: u64,
    hourly: u64,
    area_daily: u64,
    sessions: u64,
    rooms: u64,
    areas: u64,
}

/// 清理旧数据的预演与执行结果；预演时 `freed_bytes` 为预计释放空间。
#[derive(Debug, Serialize)]
pub(crate) struct CleanupResult {
    cutoff: String,
    delete: CleanupCounts,
    freed_bytes: u64,
}

fn file_bytes(path: &Path) -> u64 {
    fs::metadata(path).map(|meta| meta.len()).unwrap_or(0)
}

fn db_file_totals(db: &Path) -> u64 {
    file_bytes(db) + file_bytes(&db::sidecar(db, "-wal"))
}

pub(crate) fn data_usage() -> DataUsage {
    let Some(db) = db_path() else {
        return DataUsage::default();
    };
    let mut usage = DataUsage {
        db_bytes: file_bytes(&db),
        wal_bytes: file_bytes(&db::sidecar(&db, "-wal")),
        ..Default::default()
    };
    if !db.exists() {
        return usage;
    }
    if let Ok((history_count, first_day, last_day)) = with_db(|conn| usage_in(conn)) {
        usage.history_count = history_count;
        usage.first_day = first_day;
        usage.last_day = last_day;
    }
    usage
}

fn usage_in(conn: &Connection) -> Result<(u64, String, String), String> {
    let history_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM history", [], |row| row.get(0))
        .map_err(db_error)?;
    let mut first = String::new();
    let mut last = String::new();
    for sql in [
        "SELECT MIN(day), MAX(day) FROM daily",
        "SELECT MIN(day), MAX(day) FROM hourly",
        "SELECT MIN(day), MAX(day) FROM area_daily",
    ] {
        let (min, max): (Option<String>, Option<String>) = conn
            .query_row(sql, [], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(db_error)?;
        if let Some(day) = min {
            if first.is_empty() || day < first {
                first = day;
            }
        }
        if let Some(day) = max {
            if day > last {
                last = day;
            }
        }
    }
    Ok((history_count.max(0) as u64, first, last))
}

fn cutoff_midnight(cutoff_day: &str) -> Result<i64, String> {
    if !is_day_key(cutoff_day) {
        return Err("截止日期格式应为 YYYY-MM-DD".to_string());
    }
    let date = NaiveDate::parse_from_str(cutoff_day, "%Y-%m-%d")
        .map_err(|_| "截止日期无效".to_string())?;
    let today = local_datetime(now_ms())
        .map(|dt| dt.date_naive())
        .ok_or_else(|| "读取当前日期失败".to_string())?;
    if date > today {
        return Err("截止日期不能晚于今天".to_string());
    }
    Ok(local_midnight(date))
}

/// 某本地日期最后一毫秒；没有会话明细的旧数据用日期末尾作为最近时间。
fn day_end_ms(day: &str) -> i64 {
    match NaiveDate::parse_from_str(day, "%Y-%m-%d") {
        Ok(date) => local_midnight(date + ChronoDuration::days(1)).saturating_sub(1),
        Err(_) => 0,
    }
}

fn count_one<T: rusqlite::ToSql>(conn: &Connection, sql: &str, value: T) -> Result<u64, String> {
    let count: i64 = conn
        .query_row(sql, params![value], |row| row.get(0))
        .map_err(db_error)?;
    Ok(count.max(0) as u64)
}

fn count_old_in(conn: &Connection, cutoff_day: &str, cutoff_ms: i64) -> Result<CleanupCounts, String> {
    Ok(CleanupCounts {
        history: count_one(conn, "SELECT COUNT(*) FROM history WHERE watched_at < ?1", cutoff_ms)?,
        daily: count_one(conn, "SELECT COUNT(*) FROM daily WHERE day < ?1", cutoff_day)?,
        hourly: count_one(conn, "SELECT COUNT(*) FROM hourly WHERE day < ?1", cutoff_day)?,
        area_daily: count_one(conn, "SELECT COUNT(*) FROM area_daily WHERE day < ?1", cutoff_day)?,
        sessions: count_one(conn, "SELECT COUNT(*) FROM sessions WHERE started_at < ?1", cutoff_ms)?,
        rooms: count_one(
            conn,
            "SELECT COUNT(*) FROM rooms r WHERE NOT EXISTS (
                 SELECT 1 FROM daily d
                 WHERE d.platform = r.platform AND d.room_id = r.room_id AND d.day >= ?1)",
            cutoff_day,
        )?,
        areas: count_one(
            conn,
            "SELECT COUNT(*) FROM areas a WHERE NOT EXISTS (
                 SELECT 1 FROM area_daily d
                 WHERE d.platform = a.platform AND d.area = a.area AND d.day >= ?1)",
            cutoff_day,
        )?,
    })
}

fn total_rows(conn: &Connection) -> Result<u64, String> {
    let mut total = 0;
    for table in ["rooms", "areas", "area_daily", "daily", "hourly", "sessions", "history"] {
        let count: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))
            .map_err(db_error)?;
        total += count.max(0) as u64;
    }
    Ok(total)
}

fn estimate_freed(file_bytes: u64, total: u64, delete: &CleanupCounts) -> u64 {
    let deleted = delete.history
        + delete.daily
        + delete.hourly
        + delete.area_daily
        + delete.sessions
        + delete.rooms
        + delete.areas;
    if total == 0 || deleted == 0 {
        return 0;
    }
    ((file_bytes as u128 * deleted as u128) / total as u128).min(file_bytes as u128) as u64
}

/// 按截止日期清理旧数据：删除截止日零时之前的观看记录、统计明细与对应会话，
/// 再按剩余明细重建主播与分区的累计和最近时间，没有剩余明细的一并移除。
/// `dry_run` 为真时只统计将删除的条数并估算释放空间，不改动数据。
pub(crate) fn cleanup_old_data(cutoff_day: &str, dry_run: bool) -> Result<CleanupResult, String> {
    let cutoff_ms = cutoff_midnight(cutoff_day)?;
    let empty = |delete| CleanupResult {
        cutoff: cutoff_day.to_string(),
        delete,
        freed_bytes: 0,
    };
    let Some(db) = db_path() else {
        return Ok(empty(CleanupCounts::default()));
    };
    if !db.exists() {
        return Ok(empty(CleanupCounts::default()));
    }
    let before = db_file_totals(&db);
    let (delete, freed_bytes) = if dry_run {
        with_db(|conn| {
            let delete = count_old_in(conn, cutoff_day, cutoff_ms)?;
            let freed = estimate_freed(before, total_rows(conn)?, &delete);
            Ok((delete, freed))
        })?
    } else {
        let delete = with_db(|conn| cleanup_in(conn, cutoff_day, cutoff_ms))?;
        (delete, before.saturating_sub(db_file_totals(&db)))
    };
    Ok(CleanupResult {
        cutoff: cutoff_day.to_string(),
        delete,
        freed_bytes,
    })
}

fn cleanup_in(
    conn: &mut Connection,
    cutoff_day: &str,
    cutoff_ms: i64,
) -> Result<CleanupCounts, String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    let history = tx
        .execute("DELETE FROM history WHERE watched_at < ?1", params![cutoff_ms])
        .map_err(db_error)? as u64;
    let sessions = tx
        .execute("DELETE FROM sessions WHERE started_at < ?1", params![cutoff_ms])
        .map_err(db_error)? as u64;
    let daily = tx
        .execute("DELETE FROM daily WHERE day < ?1", params![cutoff_day])
        .map_err(db_error)? as u64;
    let hourly = tx
        .execute("DELETE FROM hourly WHERE day < ?1", params![cutoff_day])
        .map_err(db_error)? as u64;
    let area_daily = tx
        .execute("DELETE FROM area_daily WHERE day < ?1", params![cutoff_day])
        .map_err(db_error)? as u64;

    let areas = tx
        .execute(
            "DELETE FROM areas WHERE NOT EXISTS (
                 SELECT 1 FROM area_daily d
                 WHERE d.platform = areas.platform AND d.area = areas.area)",
            [],
        )
        .map_err(db_error)? as u64;
    tx.execute(
        "UPDATE areas SET
            total_ms = COALESCE((SELECT SUM(d.ms) FROM area_daily d
                                 WHERE d.platform = areas.platform AND d.area = areas.area), 0),
            visits = COALESCE((SELECT SUM(d.visits) FROM area_daily d
                               WHERE d.platform = areas.platform AND d.area = areas.area), 0)",
        [],
    )
    .map_err(db_error)?;
    rebuild_area_last_at(&tx)?;

    let rooms = tx
        .execute(
            "DELETE FROM rooms WHERE NOT EXISTS (
                 SELECT 1 FROM daily d
                 WHERE d.platform = rooms.platform AND d.room_id = rooms.room_id)",
            [],
        )
        .map_err(db_error)? as u64;
    tx.execute(
        "UPDATE rooms SET
            total_ms = COALESCE((SELECT SUM(d.ms) FROM daily d
                                 WHERE d.platform = rooms.platform AND d.room_id = rooms.room_id), 0),
            visits = COALESCE((SELECT SUM(d.visits) FROM daily d
                               WHERE d.platform = rooms.platform AND d.room_id = rooms.room_id), 0)",
        [],
    )
    .map_err(db_error)?;
    rebuild_room_last_at(&tx)?;

    tx.commit().map_err(db_error)?;
    conn.execute_batch("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")
        .map_err(db_error)?;
    crate::report::invalidate();
    Ok(CleanupCounts {
        history,
        daily,
        hourly,
        area_daily,
        sessions,
        rooms,
        areas,
    })
}

fn rebuild_room_last_at(conn: &Connection) -> Result<(), String> {
    let rows: Vec<(String, String, String, i64)> = {
        let mut stmt = conn
            .prepare(
                "SELECT r.platform, r.room_id,
                        COALESCE((SELECT MAX(d.day) FROM daily d
                                  WHERE d.platform = r.platform AND d.room_id = r.room_id), ''),
                        COALESCE((SELECT MAX(s.started_at) FROM sessions s
                                  WHERE s.platform = r.platform AND s.room_id = r.room_id), 0)
                 FROM rooms r",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .map_err(db_error)?;
        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(db_error)?);
        }
        list
    };
    let mut update = conn
        .prepare("UPDATE rooms SET last_at = ?3 WHERE platform = ?1 AND room_id = ?2")
        .map_err(db_error)?;
    for (platform, room_id, last_day, last_session) in rows {
        let last_at = if last_session > 0 {
            last_session
        } else {
            day_end_ms(&last_day)
        };
        update
            .execute(params![platform, room_id, last_at])
            .map_err(db_error)?;
    }
    Ok(())
}

fn rebuild_area_last_at(conn: &Connection) -> Result<(), String> {
    let rows: Vec<(String, String, String, i64)> = {
        let mut stmt = conn
            .prepare(
                "SELECT a.platform, a.area,
                        COALESCE((SELECT MAX(d.day) FROM area_daily d
                                  WHERE d.platform = a.platform AND d.area = a.area), ''),
                        COALESCE((SELECT MAX(s.started_at) FROM sessions s
                                  WHERE s.platform = a.platform AND s.area = a.area), 0)
                 FROM areas a",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .map_err(db_error)?;
        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(db_error)?);
        }
        list
    };
    let mut update = conn
        .prepare("UPDATE areas SET last_at = ?3 WHERE platform = ?1 AND area = ?2")
        .map_err(db_error)?;
    for (platform, area, last_day, last_session) in rows {
        let last_at = if last_session > 0 {
            last_session
        } else {
            day_end_ms(&last_day)
        };
        update
            .execute(params![platform, area, last_at])
            .map_err(db_error)?;
    }
    Ok(())
}

pub(crate) fn load_snapshot() -> Stats {
    with_db(|conn| snapshot_of(conn)).unwrap_or_default()
}

/// 从数据库重建统计快照（房间 + 分区与日明细），供同步包、备份与局域网互同步使用。
fn snapshot_of(conn: &Connection) -> Result<Stats, String> {
    let mut stats = Stats::default();
    {
        let mut stmt = conn
            .prepare(
                "SELECT platform, room_id, user_name, avatar, cover, area, total_ms, visits, last_at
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
                    row.get::<_, String>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                    row.get::<_, i64>(8)?,
                ))
            })
            .map_err(db_error)?;
        for row in rows {
            let (platform, room_id, user_name, avatar, cover, area, total_ms, visits, last_at) =
                row.map_err(db_error)?;
            stats.rooms.insert(
                format!("{platform}:{room_id}"),
                RoomStats {
                    platform,
                    room_id,
                    user_name,
                    avatar,
                    cover,
                    area,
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
                "SELECT platform, area, total_ms, visits, last_at
                 FROM areas ORDER BY platform, area",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            })
            .map_err(db_error)?;
        for row in rows {
            let (platform, area, total_ms, visits, last_at) = row.map_err(db_error)?;
            stats.areas.insert(
                format!("{platform}:{area}"),
                AreaStats {
                    platform,
                    area,
                    total_ms: total_ms.max(0) as u64,
                    visits: visits.max(0) as u64,
                    last_at: last_at.max(0) as u64,
                    daily: HashMap::new(),
                },
            );
        }
    }
    for (key, daily) in daily_maps(conn, "daily", "room_id")? {
        if let Some(room) = stats.rooms.get_mut(&key) {
            room.daily = daily;
        }
    }
    for (key, daily) in daily_maps(conn, "area_daily", "area")? {
        if let Some(area) = stats.areas.get_mut(&key) {
            area.daily = daily;
        }
    }
    {
        let mut stmt = conn
            .prepare(
                "SELECT platform, room_id, day, hour, device, ms, visits
                 FROM hourly ORDER BY platform, room_id, day, hour, device",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(HourlyStats {
                    platform: row.get(0)?,
                    room_id: row.get(1)?,
                    day: row.get(2)?,
                    hour: row.get::<_, i64>(3)?.clamp(0, 23) as u32,
                    device: row.get(4)?,
                    ms: row.get::<_, i64>(5)?.max(0) as u64,
                    visits: row.get::<_, i64>(6)?.max(0) as u64,
                })
            })
            .map_err(db_error)?;
        for row in rows {
            stats.hourly.push(row.map_err(db_error)?);
        }
    }
    {
        let mut stmt = conn
            .prepare(
                "SELECT platform, room_id, device, started_at, ms, area
                 FROM sessions ORDER BY platform, room_id, device, started_at",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(SessionStats {
                    platform: row.get(0)?,
                    room_id: row.get(1)?,
                    device: row.get(2)?,
                    started_at: row.get::<_, i64>(3)?.max(0) as u64,
                    ms: row.get::<_, i64>(4)?.max(0) as u64,
                    area: row.get(5)?,
                })
            })
            .map_err(db_error)?;
        for row in rows {
            stats.sessions.push(row.map_err(db_error)?);
        }
    }
    Ok(stats)
}

/// 读取日明细并按 `platform:第二列` 汇总：房间表第二列是房间号，分区表第二列是分区名。
fn daily_maps(
    conn: &Connection,
    table: &str,
    scope: &str,
) -> Result<HashMap<String, HashMap<String, DayStats>>, String> {
    let sql = format!(
        "SELECT platform, {scope}, day, device, ms, visits FROM {table}
         ORDER BY platform, {scope}, day, device"
    );
    let mut stmt = conn.prepare(&sql).map_err(db_error)?;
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
    let mut out: HashMap<String, HashMap<String, DayStats>> = HashMap::new();
    for row in rows {
        let (platform, scope_value, day, device, ms, visits) = row.map_err(db_error)?;
        let ms = ms.max(0) as u64;
        let visits = visits.max(0) as u64;
        let bucket = out
            .entry(format!("{platform}:{scope_value}"))
            .or_default()
            .entry(day)
            .or_default();
        bucket.ms = bucket.ms.saturating_add(ms);
        bucket.visits = bucket.visits.saturating_add(visits);
        bucket.dev.insert(device, DevCell { ms, visits });
    }
    Ok(out)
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

/// 时间范围的起点（本地零点）：today 为当天零点，week 按周一起算，all 返回 0 表示不过滤。
fn range_start(range: &str, now: i64) -> i64 {
    let Some(dt) = local_datetime(now) else {
        return 0;
    };
    let date = dt.date_naive();
    match range {
        "today" => local_midnight(date),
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

/// 把一条统计（房间或分区）的日明细按天、设备合并进对应表；空设备与非法日期跳过。
fn merge_daily_rows(
    tx: &Transaction,
    sql: &str,
    platform: &str,
    scope: &str,
    entry: &Value,
) -> Result<(), String> {
    let Some(days) = entry.get("daily").and_then(Value::as_object) else {
        return Ok(());
    };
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
            tx.prepare_cached(sql)
                .map_err(db_error)?
                .execute(params![
                    platform,
                    scope,
                    day,
                    device,
                    clamp_u64(json_num(cell.get("ms"))),
                    clamp_u64(json_num(cell.get("visits")))
                ])
                .map_err(db_error)?;
        }
    }
    Ok(())
}

/// 把同步包/备份里的统计合并进数据库：同房间、同分区、同天、同设备取较大值。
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
        for table in ["sessions", "hourly", "daily", "rooms", "area_daily", "areas"] {
            tx.execute(&format!("DELETE FROM {table}"), []).map_err(db_error)?;
        }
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
                truthy_text(entry.get("area")),
                clamp_u64(json_num(entry.get("total_ms"))),
                clamp_u64(json_num(entry.get("visits"))),
                clamp_u64(json_num(entry.get("last_at")))
            ])
            .map_err(db_error)?;
        merge_daily_rows(&tx, SQL_UPSERT_DAILY_MERGE, &platform, &room_id, entry)?;
        touched += 1;
    }
    if let Some(areas) = incoming.get("areas").and_then(Value::as_object) {
        for entry in areas.values() {
            if !entry.is_object() {
                continue;
            }
            let platform = truthy_text(entry.get("platform")).trim().to_string();
            let area = truthy_text(entry.get("area"));
            if platform.is_empty() || area.is_empty() {
                continue;
            }
            tx.prepare_cached(SQL_UPSERT_AREA_MERGE)
                .map_err(db_error)?
                .execute(params![
                    platform,
                    area,
                    clamp_u64(json_num(entry.get("total_ms"))),
                    clamp_u64(json_num(entry.get("visits"))),
                    clamp_u64(json_num(entry.get("last_at")))
                ])
                .map_err(db_error)?;
            merge_daily_rows(&tx, SQL_UPSERT_AREA_DAILY_MERGE, &platform, &area, entry)?;
        }
    }
    if let Some(rows) = incoming.get("hourly").and_then(Value::as_array) {
        for entry in rows {
            if !entry.is_object() {
                continue;
            }
            let platform = truthy_text(entry.get("platform")).trim().to_string();
            let room_id = json_text(entry.get("room_id")).trim().to_string();
            let day = truthy_text(entry.get("day"));
            let hour = json_num(entry.get("hour"));
            let device = truthy_text(entry.get("device"));
            if platform.is_empty()
                || room_id.is_empty()
                || !is_day_key(&day)
                || hour > 23
                || device.is_empty()
            {
                continue;
            }
            tx.prepare_cached(SQL_UPSERT_HOURLY_MERGE)
                .map_err(db_error)?
                .execute(params![
                    platform,
                    room_id,
                    day,
                    hour as i64,
                    device,
                    clamp_u64(json_num(entry.get("ms"))),
                    clamp_u64(json_num(entry.get("visits")))
                ])
                .map_err(db_error)?;
        }
    }
    if let Some(rows) = incoming.get("sessions").and_then(Value::as_array) {
        for entry in rows {
            if !entry.is_object() {
                continue;
            }
            let platform = truthy_text(entry.get("platform")).trim().to_string();
            let room_id = json_text(entry.get("room_id")).trim().to_string();
            if platform.is_empty() || room_id.is_empty() {
                continue;
            }
            tx.prepare_cached(SQL_UPSERT_SESSION_MERGE)
                .map_err(db_error)?
                .execute(params![
                    platform,
                    room_id,
                    truthy_text(entry.get("device")),
                    clamp_u64(json_num(entry.get("started_at"))),
                    clamp_u64(json_num(entry.get("ms"))),
                    truthy_text(entry.get("area"))
                ])
                .map_err(db_error)?;
        }
    }
    tx.commit().map_err(db_error)?;
    crate::report::invalidate();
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
                    "area": "网游",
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
        assert_eq!(room.area, "网游");
        let area = snapshot.areas.get("bilibili:网游").expect("旧统计回填分区");
        assert_eq!((area.total_ms, area.visits), (1000, 1));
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
        let area = snapshot.areas.get("douyin:游戏").expect("分区统计");
        assert_eq!(area.total_ms, 1500);
        assert_eq!(area.visits, 3, "空分区进房沿用房间已有分区");
        let area_bucket = area.daily.get(&day_key(now_ms())).expect("分区当日桶");
        assert_eq!(area_bucket.dev["dev-a"].ms, 1500);
        assert_eq!(area_bucket.dev["dev-a"].visits, 2);
        assert_eq!(area_bucket.dev["dev-b"].visits, 1);
    }

    #[test]
    fn 进房与观看写入分区小时与会话() {
        let mut conn = memory_db();
        bump_visit_in(&mut conn, "douyin", "88", "主播甲", "", "", "游戏", "dev-a").expect("进房");
        add_watch_time_in(&mut conn, "douyin", "88", 1500, "dev-a").expect("时长1");
        add_watch_time_in(&mut conn, "douyin", "88", 2500, "dev-a").expect("时长2");
        // 第二次进房开启新会话，后续时长记到新会话。
        std::thread::sleep(std::time::Duration::from_millis(2));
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
        let sessions: Vec<(i64, String)> = conn
            .prepare("SELECT ms, area FROM sessions WHERE platform = 'douyin' AND room_id = '88' ORDER BY started_at")
            .expect("查询会话")
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .expect("遍历会话")
            .map(|row| row.expect("会话时长"))
            .collect();
        assert_eq!(sessions, vec![(4000, "游戏".to_string()), (5000, "游戏".to_string())]);
        let area: (i64, i64) = conn
            .query_row(
                "SELECT total_ms, visits FROM areas WHERE platform = 'douyin' AND area = '游戏'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("分区累计");
        assert_eq!(area, (9000, 2));
    }

    #[test]
    fn 同一主播换分区按会话归属() {
        let mut conn = memory_db();
        bump_visit_in(&mut conn, "bilibili", "7", "主播", "", "", "A分区", "dev-a").expect("进房 A");
        add_watch_time_in(&mut conn, "bilibili", "7", 1500, "dev-a").expect("时长 A");
        bump_visit_in(&mut conn, "bilibili", "7", "", "", "", "B分区", "dev-a").expect("进房 B");
        add_watch_time_in(&mut conn, "bilibili", "7", 2500, "dev-a").expect("时长 B");

        let snapshot = snapshot_of(&conn).expect("快照");
        let a = snapshot.areas.get("bilibili:A分区").expect("A 分区");
        assert_eq!((a.total_ms, a.visits), (1500, 1));
        let b = snapshot.areas.get("bilibili:B分区").expect("B 分区");
        assert_eq!((b.total_ms, b.visits), (2500, 1));
        assert_eq!(b.daily.len(), 1);
        assert_eq!(snapshot.rooms.get("bilibili:7").expect("房间").area, "B分区");
        let room_area: String = conn
            .query_row(
                "SELECT area FROM rooms WHERE platform = 'bilibili' AND room_id = '7'",
                [],
                |row| row.get(0),
            )
            .expect("房间分区");
        assert_eq!(room_area, "B分区");
    }

    #[test]
    fn 分区统计合并取大值且旧包不动本机分区() {
        let mut conn = memory_db();
        bump_visit_in(&mut conn, "bilibili", "1", "主播", "", "", "网游", "dev-local").expect("进房");
        add_watch_time_in(&mut conn, "bilibili", "1", 1500, "dev-local").expect("时长");
        let mut incoming = json!({
            "v": 3,
            "rooms": {
                "bilibili:1": { "platform": "bilibili", "room_id": "1", "user_name": "主播", "area": "网游" }
            },
            "areas": {
                "bilibili:网游": {
                    "platform": "bilibili", "area": "网游", "total_ms": 5000, "visits": 4, "last_at": 200,
                    "daily": {
                        "2026-12-18": { "ms": 5000, "visits": 4, "dev": { "dev-local": { "ms": 5000, "visits": 4 } } }
                    }
                },
                "bilibili:手游": {
                    "platform": "bilibili", "area": "手游", "total_ms": 3000, "visits": 1, "last_at": 300,
                    "daily": { "2026-12-19": { "ms": 3000, "visits": 1, "dev": { "dev-a": { "ms": 3000, "visits": 1 } } } }
                }
            }
        });
        merge_into_db(&mut conn, &incoming, false).expect("合并分区");
        let snapshot = snapshot_of(&conn).expect("快照");
        let net = snapshot.areas.get("bilibili:网游").expect("网游");
        assert_eq!((net.total_ms, net.visits), (5000, 4));
        assert!(net.last_at >= 200);
        assert_eq!(net.daily.len(), 2, "本机当天与包内日期都保留");
        assert_eq!(snapshot.areas.get("bilibili:手游").expect("手游").total_ms, 3000);

        // 旧包没有 areas 段：不覆盖本机分区统计；包内房间资料更新则照常合并。
        merge_into_db(
            &mut conn,
            &json!({ "rooms": { "bilibili:1": {
                "platform": "bilibili", "room_id": "1", "area": "新分区", "last_at": 9999999999999i64
            } } }),
            false,
        )
        .expect("合并旧包");
        let snapshot = snapshot_of(&conn).expect("快照");
        assert_eq!(snapshot.areas.len(), 2);
        assert_eq!(snapshot.rooms.get("bilibili:1").expect("房间").area, "新分区");

        // 替换模式只保留包内分区。
        incoming["areas"].as_object_mut().unwrap().remove("bilibili:网游");
        merge_into_db(&mut conn, &incoming, true).expect("替换分区");
        let snapshot = snapshot_of(&conn).expect("快照");
        assert!(!snapshot.areas.contains_key("bilibili:网游"));
        assert_eq!(snapshot.areas.get("bilibili:手游").expect("手游").total_ms, 3000);
    }

    #[test]
    fn 清空统计只清统计表并保留观看记录() {
        let dir = temp_dir("clear");
        let db = dir.join("stats.db");
        let legacy = dir.join("stats.json");
        {
            let mut conn = open_connection(&db, Some(&legacy)).expect("打开");
            bump_visit_in(&mut conn, "kuaishou", "9", "主播", "", "", "游戏", "dev-a").expect("进房");
            add_watch_time_in(&mut conn, "kuaishou", "9", 2000, "dev-a").expect("时长");
            conn.execute(
                "INSERT INTO history (platform, room_id, title, watched_at)
                 VALUES ('kuaishou', '9', '主播', 100)",
                [],
            )
            .expect("写观看记录");
            // 灌入一批统计行，验证清空后 VACUUM 回收数据文件空间。
            let tx = conn.transaction().expect("事务");
            for index in 0..2000 {
                let room_id = index.to_string();
                tx.execute(
                    "INSERT INTO rooms (platform, room_id, total_ms) VALUES ('bilibili', ?1, 1)",
                    [&room_id],
                )
                .expect("写房间");
                tx.execute(
                    "INSERT INTO daily (platform, room_id, day, device, ms, visits)
                     VALUES ('bilibili', ?1, '2026-01-01', 'dev', 1, 1)",
                    [&room_id],
                )
                .expect("写日明细");
            }
            tx.commit().expect("提交");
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
        let pages: i64 = conn
            .query_row("PRAGMA page_count", [], |row| row.get(0))
            .expect("清空后的页数");
        assert!(pages < 50, "清空后数据文件缩回空库大小：{pages} 页");
        let snapshot = snapshot_of(&conn).expect("快照");
        assert!(snapshot.rooms.is_empty());
        assert!(snapshot.areas.is_empty());
        for table in ["hourly", "sessions", "area_daily", "areas"] {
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
    fn 按截止日期清理旧数据并重建累计与分区() {
        let mut conn = memory_db();
        let cutoff_day = "2026-01-01";
        let cutoff_ms = local_midnight(NaiveDate::from_ymd_opt(2026, 1, 1).expect("截止日"));
        let old_ms = cutoff_ms - 5_000;
        let new_ms = cutoff_ms + 5_000;
        conn.execute_batch(
            "INSERT INTO rooms (platform, room_id, user_name, area, total_ms, visits, last_at) VALUES
                ('bilibili', 'old', '旧主播', '旧分区', 999, 9, 1),
                ('bilibili', 'keep', '保留主播', '新分区', 999, 9, 1),
                ('bilibili', 'daily_only', '无会话', '', 999, 9, 1);
             INSERT INTO daily (platform, room_id, day, device, ms, visits) VALUES
                ('bilibili', 'old', '2025-12-31', 'dev-a', 1000, 1),
                ('bilibili', 'keep', '2025-12-31', 'dev-a', 2000, 2),
                ('bilibili', 'keep', '2026-01-01', 'dev-a', 3000, 3),
                ('bilibili', 'daily_only', '2026-01-02', 'dev-a', 400, 1);
             INSERT INTO hourly (platform, room_id, day, hour, device, ms, visits) VALUES
                ('bilibili', 'old', '2025-12-31', 10, 'dev-a', 1000, 1),
                ('bilibili', 'keep', '2025-12-31', 10, 'dev-a', 2000, 2),
                ('bilibili', 'keep', '2026-01-01', 11, 'dev-a', 3000, 3);
             INSERT INTO sessions (platform, room_id, device, started_at, ms, area) VALUES
                ('bilibili', 'old', 'dev-a', 100, 1000, '旧分区'),
                ('bilibili', 'keep', 'dev-a', 200, 2000, '旧分区'),
                ('bilibili', 'keep', 'dev-a', 3000, 3000, '新分区');
             INSERT INTO areas (platform, area, total_ms, visits, last_at) VALUES
                ('bilibili', '旧分区', 999, 9, 1),
                ('bilibili', '新分区', 999, 9, 1);
             INSERT INTO area_daily (platform, area, day, device, ms, visits) VALUES
                ('bilibili', '旧分区', '2025-12-31', 'dev-a', 3000, 3),
                ('bilibili', '新分区', '2026-01-01', 'dev-a', 3000, 3);
             INSERT INTO history (platform, room_id, title, watched_at) VALUES
                ('bilibili', 'old', '旧记录', 100),
                ('bilibili', 'keep', '新记录', 9000);",
        )
        .expect("写入种子数据");
        // 会话时间戳改到截止日前后，验证按毫秒时间戳删除。
        conn.execute(
            "UPDATE sessions SET started_at = ?1 WHERE started_at IN (100, 200)",
            params![old_ms],
        )
        .expect("旧会话时间");
        conn.execute(
            "UPDATE sessions SET started_at = ?1 WHERE started_at = 3000",
            params![new_ms],
        )
        .expect("新会话时间");
        conn.execute(
            "UPDATE history SET watched_at = ?1 WHERE room_id = 'old'",
            params![old_ms],
        )
        .expect("旧记录时间");
        conn.execute(
            "UPDATE history SET watched_at = ?1 WHERE room_id = 'keep'",
            params![new_ms],
        )
        .expect("新记录时间");

        let preview = count_old_in(&conn, cutoff_day, cutoff_ms).expect("预演计数");
        assert_eq!(
            (
                preview.history,
                preview.daily,
                preview.hourly,
                preview.area_daily,
                preview.sessions,
                preview.rooms,
                preview.areas
            ),
            (1, 2, 2, 1, 2, 1, 1)
        );

        let deleted = cleanup_in(&mut conn, cutoff_day, cutoff_ms).expect("清理旧数据");
        assert_eq!(
            (
                deleted.history,
                deleted.daily,
                deleted.hourly,
                deleted.area_daily,
                deleted.sessions,
                deleted.rooms,
                deleted.areas
            ),
            (1, 2, 2, 1, 2, 1, 1)
        );

        let snapshot = snapshot_of(&conn).expect("清理后快照");
        assert!(!snapshot.rooms.contains_key("bilibili:old"), "没有剩余明细的主播移除");
        assert!(snapshot.rooms.contains_key("bilibili:daily_only"), "无会话但有日明细的主播保留");
        let keep = snapshot.rooms.get("bilibili:keep").expect("保留主播");
        assert_eq!((keep.total_ms, keep.visits, keep.last_at), (3000, 3, new_ms as u64));
        let daily_only = snapshot.rooms.get("bilibili:daily_only").expect("无会话主播");
        assert_eq!(
            (daily_only.total_ms, daily_only.visits, daily_only.last_at),
            (400, 1, day_end_ms("2026-01-02") as u64)
        );
        assert!(!snapshot.areas.contains_key("bilibili:旧分区"), "旧分区移除");
        let area = snapshot.areas.get("bilibili:新分区").expect("新分区保留");
        assert_eq!((area.total_ms, area.visits, area.last_at), (3000, 3, new_ms as u64));

        let history_rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM history", [], |row| row.get(0))
            .expect("剩余观看记录");
        assert_eq!(history_rows, 1);
        let old_hourly: i64 = conn
            .query_row("SELECT COUNT(*) FROM hourly WHERE day < ?1", [cutoff_day], |row| row.get(0))
            .expect("旧小时统计");
        assert_eq!(old_hourly, 0);

        // 同一截止日期再清一次不再删除任何行。
        let again = cleanup_in(&mut conn, cutoff_day, cutoff_ms).expect("再次清理");
        assert_eq!(
            again.history + again.daily + again.hourly + again.area_daily + again.sessions + again.rooms + again.areas,
            0
        );
        assert!(cutoff_midnight("2026/01/01").is_err());
        assert!(cutoff_midnight("2026-02-31").is_err());
        assert!(cutoff_midnight("2999-01-01").is_err());
        assert!(cutoff_midnight(&day_key(now_ms())).is_ok());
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
        // 资料按 last_at 新者优先：本机更晚，昵称保留；封面本机为空，用包内补齐。
        assert_eq!(entry.user_name, "旧名");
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
    fn 双设备互同步后统计快照完全一致() {
        let mut a = memory_db();
        let mut b = memory_db();
        bump_visit_in(&mut a, "bilibili", "1", "主播", "", "", "网游", "dev-a").expect("A 进房");
        add_watch_time_in(&mut a, "bilibili", "1", 1500, "dev-a").expect("A 时长");
        std::thread::sleep(std::time::Duration::from_millis(2));
        bump_visit_in(&mut b, "bilibili", "1", "主播", "", "", "手游", "dev-b").expect("B 进房");
        add_watch_time_in(&mut b, "bilibili", "1", 2500, "dev-b").expect("B 时长");
        bump_visit_in(&mut b, "huya", "2", "主播2", "", "", "单机", "dev-b").expect("B 另一间");
        add_watch_time_in(&mut b, "huya", "2", 1000, "dev-b").expect("B 另一间时长");
        // 模拟局域网互同步：B 并入 A 的快照后返回，再并回 A。
        let snap_a = serde_json::to_value(snapshot_of(&a).expect("A 快照")).expect("序列化");
        merge_into_db(&mut b, &snap_a, false).expect("B 并入 A");
        let reply = serde_json::to_value(snapshot_of(&b).expect("B 快照")).expect("序列化");
        merge_into_db(&mut a, &reply, false).expect("A 并入 B");
        let final_a = serde_json::to_value(snapshot_of(&a).expect("A 快照")).expect("序列化");
        let final_b = serde_json::to_value(snapshot_of(&b).expect("B 快照")).expect("序列化");
        assert_eq!(final_a, final_b);
        assert_eq!(final_a["areas"].as_object().expect("分区").len(), 3);
        assert_eq!(final_a["sessions"].as_array().expect("会话").len(), 3);
        assert_eq!(final_a["hourly"].as_array().expect("小时").len(), 3);
    }

    #[test]
    fn 不同资料与分区的房间双向合并结果一致() {
        let seed_a = json!({
            "v": 3,
            "rooms": { "bilibili:1": {
                "platform": "bilibili", "room_id": "1", "user_name": "甲",
                "avatar": "https://img/a.jpg", "cover": "https://img/ca.jpg", "area": "网游",
                "total_ms": 1000, "visits": 1, "last_at": 10,
                "daily": { "2026-12-30": { "ms": 1000, "visits": 1, "dev": { "dev-a": { "ms": 1000, "visits": 1 } } } }
            } },
            "areas": { "bilibili:网游": {
                "platform": "bilibili", "area": "网游", "total_ms": 1000, "visits": 1, "last_at": 10,
                "daily": { "2026-12-30": { "ms": 1000, "visits": 1, "dev": { "dev-a": { "ms": 1000, "visits": 1 } } } }
            } },
            "sessions": [{ "platform": "bilibili", "room_id": "1", "device": "dev-a", "started_at": 100, "ms": 1000, "area": "网游" }]
        });
        let seed_b = json!({
            "v": 3,
            "rooms": { "bilibili:1": {
                "platform": "bilibili", "room_id": "1", "user_name": "乙",
                "avatar": "https://img/b.jpg", "cover": "https://img/cb.jpg", "area": "手游",
                "total_ms": 2000, "visits": 2, "last_at": 20,
                "daily": { "2026-12-31": { "ms": 2000, "visits": 2, "dev": { "dev-b": { "ms": 2000, "visits": 2 } } } }
            } },
            "areas": { "bilibili:手游": {
                "platform": "bilibili", "area": "手游", "total_ms": 2000, "visits": 2, "last_at": 20,
                "daily": { "2026-12-31": { "ms": 2000, "visits": 2, "dev": { "dev-b": { "ms": 2000, "visits": 2 } } } }
            } },
            "sessions": [{ "platform": "bilibili", "room_id": "1", "device": "dev-a", "started_at": 100, "ms": 1500, "area": "手游" }]
        });
        let mut a = db_with(&seed_a);
        let mut b = db_with(&seed_b);
        let snap_a = serde_json::to_value(snapshot_of(&a).expect("A 快照")).expect("序列化");
        merge_into_db(&mut b, &snap_a, false).expect("B 并入 A");
        let snap_b = serde_json::to_value(snapshot_of(&b).expect("B 快照")).expect("序列化");
        merge_into_db(&mut a, &snap_b, false).expect("A 并入 B");
        let final_a = serde_json::to_value(snapshot_of(&a).expect("A 快照")).expect("序列化");
        let final_b = serde_json::to_value(snapshot_of(&b).expect("B 快照")).expect("序列化");
        assert_eq!(final_a, final_b, "两端资料、分区与会话分区一致");
        let room = &final_a["rooms"]["bilibili:1"];
        assert_eq!(room["last_at"], 20);
        assert_eq!(room["user_name"], "乙", "last_at 较新一侧的资料优先");
        assert_eq!(room["avatar"], "https://img/b.jpg");
        assert_eq!(room["cover"], "https://img/cb.jpg");
        assert_eq!(room["area"], "手游");
        assert_eq!(room["total_ms"], 2000);
        let session = &final_a["sessions"][0];
        assert_eq!(session["ms"], 1500);
        assert_eq!(session["area"], "网游", "会话分区两边都非空时取字典序较大值");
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
        let yesterday = "2026-12-17";
        let old_day = "2026-10-01";
        let seed = json!({
            "rooms": {
                "bilibili:1": {
                    "platform": "bilibili", "room_id": "1", "user_name": "主播1", "cover": "", "last_at": 10,
                    "daily": {
                        today: { "dev": { "dev-local": { "ms": 600000, "visits": 3 }, "dev-other": { "ms": 4200, "visits": 2 } } },
                        yesterday: { "dev": { "dev-local": { "ms": 9000, "visits": 1 } } },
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
        assert_eq!(view.total_ms, 620200);
        assert_eq!(view.total_visits, 7);
        assert_eq!(view.active_days, 2);
        assert_eq!(view.rooms.len(), 2);
        assert_eq!(view.rooms[0].room_id, "1");
        assert_eq!(view.devices.len(), 2);
        assert_eq!(view.devices[0].id, "dev-local");
        assert_eq!(view.devices[0].ms, 616000);
        assert_eq!(view.devices[1].ms, 4200);

        // 今天只算当天，昨天与更早的不计入。
        let day_view = view_of(&conn, "today", Vec::new(), "dev-local", now).expect("今日视图");
        assert_eq!(day_view.total_ms, 611200);
        assert_eq!(day_view.total_visits, 6);
        assert_eq!(day_view.active_days, 1);
        assert_eq!(day_view.rooms.len(), 2);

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
