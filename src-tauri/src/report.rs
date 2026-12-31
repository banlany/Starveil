//! 月度 / 年度观看报告：只读聚合 `daily`、`rooms`、`hourly`、`sessions`。
//! 报告不落库，按期间实时聚合，结果缓存到下一次统计写入或清空；返回结构见 `docs/sqlite.md` 的报告一节。
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use chrono::{Datelike, Local, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::db::{db_error, with_db};
use crate::stats::local_midnight;

/// 统计写入或清空后递增，报告缓存随之失效。
static EPOCH: AtomicU64 = AtomicU64::new(0);

/// 最近几份报告：年度 / 月度切换时命中，数据变化后由新的 epoch 淘汰。
static CACHE: Mutex<Vec<(u64, String, Report)>> = Mutex::new(Vec::new());
const CACHE_LIMIT: usize = 8;

pub(crate) fn invalidate() {
    EPOCH.fetch_add(1, Ordering::Relaxed);
}

#[derive(Debug, Serialize)]
pub(crate) struct ReportPeriods {
    /// 有观看数据的月份，倒序（`YYYY-MM`）。
    months: Vec<String>,
    /// 有观看数据的年份，倒序（`YYYY`）。
    years: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Report {
    period: String,
    kind: String,
    start_day: String,
    end_day: String,
    days_in_period: u32,
    /// 区间内截至今天的自然日数，年度报告在 12 月中旬推出后继续增长到年底。
    elapsed_days: u32,
    total_ms: u64,
    total_visits: u64,
    active_days: u32,
    room_count: u32,
    avg_daily_ms: u64,
    prev_ms: u64,
    prev_visits: u64,
    prev_active_days: u32,
    platforms: Vec<PlatformStat>,
    top_rooms: Vec<RoomStat>,
    days: Vec<DayStat>,
    /// 周一为 0 到周日为 6 的时长合计。
    weekdays: Vec<u64>,
    hours: Vec<u64>,
    hour_visits: Vec<u64>,
    areas: Vec<AreaStat>,
    devices: Vec<DeviceStat>,
    new_room_count: u32,
    new_rooms: Vec<RoomStat>,
    companion: Option<Companion>,
    longest_streak: u32,
    longest_streak_start: String,
    longest_streak_end: String,
    session_count: u32,
    session_avg_ms: u64,
    session_longest: Option<SessionTop>,
}

#[derive(Clone, Debug, Serialize)]
struct PlatformStat {
    platform: String,
    ms: u64,
    visits: u64,
    rooms: u32,
}

#[derive(Clone, Debug, Serialize)]
struct RoomStat {
    platform: String,
    room_id: String,
    user_name: String,
    avatar: String,
    cover: String,
    ms: u64,
    visits: u64,
}

#[derive(Clone, Debug, Serialize)]
struct DayStat {
    day: String,
    ms: u64,
    visits: u64,
}

#[derive(Clone, Debug, Serialize)]
struct AreaStat {
    area: String,
    ms: u64,
    visits: u64,
}

#[derive(Clone, Debug, Serialize)]
struct DeviceStat {
    device: String,
    ms: u64,
    visits: u64,
}

#[derive(Clone, Debug, Serialize)]
struct Companion {
    platform: String,
    room_id: String,
    user_name: String,
    avatar: String,
    cover: String,
    ms: u64,
    visits: u64,
    first_day: String,
    watched_days: u32,
}

#[derive(Clone, Debug, Serialize)]
struct SessionTop {
    ms: u64,
    started_at: i64,
    platform: String,
    room_id: String,
    user_name: String,
}

struct PeriodSpec {
    period: String,
    kind: &'static str,
    start: NaiveDate,
    end: NaiveDate,
    prev_start: NaiveDate,
    prev_end: NaiveDate,
}

/// 支持 `YYYY`（年度）与 `YYYY-MM`（月度）；非法格式直接报错。
fn parse_period(period: &str) -> Result<PeriodSpec, String> {
    let bytes = period.as_bytes();
    let digits = |slice: &[u8]| slice.iter().all(u8::is_ascii_digit);
    let invalid = || format!("报告期间格式错误：{period}");
    let date = |year: i32, month: u32, day: u32| -> Result<NaiveDate, String> {
        NaiveDate::from_ymd_opt(year, month, day).ok_or_else(invalid)
    };
    if bytes.len() == 4 && digits(bytes) {
        let year: i32 = period.parse().map_err(|_| invalid())?;
        if !(2000..=2100).contains(&year) {
            return Err(invalid());
        }
        return Ok(PeriodSpec {
            period: period.to_string(),
            kind: "year",
            start: date(year, 1, 1)?,
            end: date(year, 12, 31)?,
            prev_start: date(year - 1, 1, 1)?,
            prev_end: date(year - 1, 12, 31)?,
        });
    }
    if bytes.len() == 7 && bytes[4] == b'-' && digits(&bytes[..4]) && digits(&bytes[5..]) {
        let year: i32 = period[..4].parse().map_err(|_| invalid())?;
        let month: u32 = period[5..].parse().map_err(|_| invalid())?;
        if !(2000..=2100).contains(&year) || !(1..=12).contains(&month) {
            return Err(invalid());
        }
        let start = date(year, month, 1)?;
        let end = if month == 12 {
            date(year, 12, 31)?
        } else {
            date(year, month + 1, 1)? - chrono::Duration::days(1)
        };
        let (prev_year, prev_month) = if month == 1 {
            (year - 1, 12)
        } else {
            (year, month - 1)
        };
        let prev_start = date(prev_year, prev_month, 1)?;
        let prev_end = start - chrono::Duration::days(1);
        return Ok(PeriodSpec {
            period: period.to_string(),
            kind: "month",
            start,
            end,
            prev_start,
            prev_end,
        });
    }
    Err(invalid())
}

fn day_text(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

fn count_u32(value: i64) -> u32 {
    value.max(0) as u32
}

fn ms_u64(value: i64) -> u64 {
    value.max(0) as u64
}

pub(crate) fn periods() -> Result<ReportPeriods, String> {
    with_db(|conn| periods_of(conn))
}

fn periods_of(conn: &Connection) -> Result<ReportPeriods, String> {
    let mut stmt = conn
        .prepare(
            "SELECT substr(day, 1, 7) AS month FROM daily
             WHERE ms > 0 OR visits > 0
             GROUP BY month ORDER BY month DESC",
        )
        .map_err(db_error)?;
    let months: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_error)?
        .map(|row| row.map_err(db_error))
        .collect::<Result<_, _>>()?;
    let mut years: Vec<String> = Vec::new();
    for month in &months {
        let year = month.chars().take(4).collect::<String>();
        if years.last() != Some(&year) {
            years.push(year);
        }
    }
    Ok(ReportPeriods { months, years })
}

pub(crate) fn load(period: &str) -> Result<Report, String> {
    let spec = parse_period(period)?;
    let today = Local::now().date_naive();
    let epoch = EPOCH.load(Ordering::Relaxed);
    let key = format!("{period}|{today}");
    if let Some(report) = cached(epoch, &key) {
        return Ok(report);
    }
    let report = with_db(|conn| load_of(conn, &spec, today))?;
    let mut cache = CACHE.lock().unwrap_or_else(|error| error.into_inner());
    cache.retain(|(entry_epoch, entry_key, _)| *entry_epoch == epoch && entry_key != &key);
    cache.push((epoch, key, report.clone()));
    if cache.len() > CACHE_LIMIT {
        cache.remove(0);
    }
    Ok(report)
}

fn cached(epoch: u64, key: &str) -> Option<Report> {
    let cache = CACHE.lock().unwrap_or_else(|error| error.into_inner());
    cache
        .iter()
        .find(|(entry_epoch, entry_key, _)| *entry_epoch == epoch && entry_key == key)
        .map(|(_, _, report)| report.clone())
}

fn load_of(conn: &Connection, spec: &PeriodSpec, today: NaiveDate) -> Result<Report, String> {
    let start = day_text(spec.start);
    let end = day_text(spec.end);
    let prev_start = day_text(spec.prev_start);
    let prev_end = day_text(spec.prev_end);
    let days_in_period = (spec.end - spec.start).num_days() as u32 + 1;
    let elapsed_end = spec.end.min(today);
    let elapsed_days = if elapsed_end < spec.start {
        0
    } else {
        (elapsed_end - spec.start).num_days() as u32 + 1
    };

    // 一次查回本期与上期的全部有效日，按日键拆开：逐日图、总览、星期分布与上期对比共用。
    let mut days = Vec::new();
    let mut prev_ms = 0u64;
    let mut prev_visits = 0u64;
    let mut prev_active_days = 0u32;
    {
        let mut stmt = conn
            .prepare(
                "SELECT day, SUM(ms), SUM(visits) FROM daily
                 WHERE ((day >= ?3 AND day <= ?4) OR (day >= ?1 AND day <= ?2))
                   AND (ms > 0 OR visits > 0)
                 GROUP BY day ORDER BY day",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map(params![start, end, prev_start, prev_end], |row| {
                Ok(DayStat {
                    day: row.get(0)?,
                    ms: ms_u64(row.get::<_, i64>(1)?),
                    visits: ms_u64(row.get::<_, i64>(2)?),
                })
            })
            .map_err(db_error)?;
        for row in rows {
            let item = row.map_err(db_error)?;
            if item.day >= start {
                days.push(item);
            } else {
                prev_ms = prev_ms.saturating_add(item.ms);
                prev_visits = prev_visits.saturating_add(item.visits);
                prev_active_days += 1;
            }
        }
    }
    let total_ms = days.iter().map(|day| day.ms).sum::<u64>();
    let total_visits = days.iter().map(|day| day.visits).sum::<u64>();
    let active_days = days.len() as u32;
    let avg_daily_ms = if active_days > 0 {
        total_ms / active_days as u64
    } else {
        0
    };

    let mut weekdays = vec![0u64; 7];
    for day in &days {
        if let Ok(date) = NaiveDate::parse_from_str(&day.day, "%Y-%m-%d") {
            weekdays[date.weekday().num_days_from_monday() as usize] += day.ms;
        }
    }

    // 一次扫全表算出每个房间本期的汇总、历史首看日与资料；排行、分区、陪伴与新主播都由这里派生。
    let rooms = room_aggs(conn, &start, &end)?;
    let room_count = rooms.len() as u32;

    let mut platforms: Vec<PlatformStat> = Vec::new();
    for room in &rooms {
        match platforms.iter_mut().find(|item| item.platform == room.platform) {
            Some(item) => {
                item.ms = item.ms.saturating_add(room.ms);
                item.visits = item.visits.saturating_add(room.visits);
                item.rooms += 1;
            }
            None => platforms.push(PlatformStat {
                platform: room.platform.clone(),
                ms: room.ms,
                visits: room.visits,
                rooms: 1,
            }),
        }
    }
    platforms.sort_by(|a, b| {
        b.ms.cmp(&a.ms)
            .then_with(|| b.visits.cmp(&a.visits))
            .then_with(|| a.platform.cmp(&b.platform))
    });

    let mut ranked: Vec<&RoomAgg> = rooms.iter().collect();
    ranked.sort_by(|a, b| {
        b.ms.cmp(&a.ms)
            .then_with(|| b.visits.cmp(&a.visits))
            .then_with(|| a.platform.cmp(&b.platform))
            .then_with(|| a.room_id.cmp(&b.room_id))
    });
    let top_rooms: Vec<RoomStat> = ranked.into_iter().take(10).map(RoomAgg::stat).collect();

    let companion = rooms
        .iter()
        .min_by(|a, b| {
            a.first_day
                .cmp(&b.first_day)
                .then_with(|| b.ms.cmp(&a.ms))
                .then_with(|| a.platform.cmp(&b.platform))
                .then_with(|| a.room_id.cmp(&b.room_id))
        })
        .map(|room| Companion {
            platform: room.platform.clone(),
            room_id: room.room_id.clone(),
            user_name: room.user_name.clone(),
            avatar: room.avatar.clone(),
            cover: room.cover.clone(),
            ms: room.ms,
            visits: room.visits,
            first_day: room.first_day.clone(),
            watched_days: room.watched_days,
        });

    let mut fresh: Vec<&RoomAgg> = rooms
        .iter()
        .filter(|room| room.first_day >= start && room.first_day <= end)
        .collect();
    fresh.sort_by(|a, b| {
        b.ms.cmp(&a.ms)
            .then_with(|| b.visits.cmp(&a.visits))
            .then_with(|| a.platform.cmp(&b.platform))
            .then_with(|| a.room_id.cmp(&b.room_id))
    });
    let new_room_count = fresh.len() as u32;
    let new_rooms: Vec<RoomStat> = fresh.into_iter().take(5).map(RoomAgg::stat).collect();

    // 分区排行取分区日明细，同一主播换分区后分别计入各自分区与时段。
    let mut areas = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT area, SUM(ms), SUM(visits) FROM area_daily
                 WHERE day >= ?1 AND day <= ?2
                 GROUP BY area
                 HAVING SUM(ms) > 0 OR SUM(visits) > 0
                 ORDER BY SUM(ms) DESC, area
                 LIMIT 8",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map(params![start, end], |row| {
                Ok(AreaStat {
                    area: row.get(0)?,
                    ms: ms_u64(row.get::<_, i64>(1)?),
                    visits: ms_u64(row.get::<_, i64>(2)?),
                })
            })
            .map_err(db_error)?;
        for row in rows {
            areas.push(row.map_err(db_error)?);
        }
    }

    let mut hours = vec![0u64; 24];
    let mut hour_visits = vec![0u64; 24];
    {
        let mut stmt = conn
            .prepare(
                "SELECT hour, SUM(ms), SUM(visits) FROM hourly
                 WHERE day >= ?1 AND day <= ?2 AND (ms > 0 OR visits > 0)
                 GROUP BY hour",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map(params![start, end], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })
            .map_err(db_error)?;
        for row in rows {
            let (hour, ms, visits) = row.map_err(db_error)?;
            if (0..24).contains(&hour) {
                hours[hour as usize] = ms_u64(ms);
                hour_visits[hour as usize] = ms_u64(visits);
            }
        }
    }

    let mut devices = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT device, SUM(ms), SUM(visits) FROM daily
                 WHERE day >= ?1 AND day <= ?2
                 GROUP BY device
                 HAVING SUM(ms) > 0 OR SUM(visits) > 0
                 ORDER BY SUM(ms) DESC, device",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map(params![start, end], |row| {
                Ok(DeviceStat {
                    device: row.get(0)?,
                    ms: ms_u64(row.get::<_, i64>(1)?),
                    visits: ms_u64(row.get::<_, i64>(2)?),
                })
            })
            .map_err(db_error)?;
        for row in rows {
            devices.push(row.map_err(db_error)?);
        }
    }

    let (longest_streak, longest_streak_start, longest_streak_end) = longest_streak(&days);

    let start_ms = local_midnight(spec.start);
    let end_next = spec.end.succ_opt().unwrap_or(spec.end);
    let end_ms = local_midnight(end_next);
    let (session_count, session_ms): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(ms), 0) FROM sessions
             WHERE started_at >= ?1 AND started_at < ?2 AND ms > 0",
            params![start_ms, end_ms],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_error)?;
    let session_count = count_u32(session_count);
    let session_avg_ms = if session_count > 0 {
        ms_u64(session_ms) / session_count as u64
    } else {
        0
    };
    let session_longest = conn
        .query_row(
            "SELECT s.ms, s.started_at, s.platform, s.room_id, COALESCE(r.user_name, '')
             FROM sessions s
             LEFT JOIN rooms r ON r.platform = s.platform AND r.room_id = s.room_id
             WHERE s.started_at >= ?1 AND s.started_at < ?2 AND s.ms > 0
            ORDER BY s.ms DESC, s.started_at DESC
            LIMIT 1",
            params![start_ms, end_ms],
            |row| {
                Ok(SessionTop {
                    ms: ms_u64(row.get::<_, i64>(0)?),
                    started_at: row.get(1)?,
                    platform: row.get(2)?,
                    room_id: row.get(3)?,
                    user_name: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(db_error)?;

    Ok(Report {
        period: spec.period.clone(),
        kind: spec.kind.to_string(),
        start_day: start,
        end_day: end,
        days_in_period,
        elapsed_days,
        total_ms,
        total_visits,
        active_days,
        room_count,
        avg_daily_ms,
        prev_ms,
        prev_visits,
        prev_active_days,
        platforms,
        top_rooms,
        days,
        weekdays,
        hours,
        hour_visits,
        areas,
        devices,
        new_room_count,
        new_rooms,
        companion,
        longest_streak,
        longest_streak_start,
        longest_streak_end,
        session_count,
        session_avg_ms,
        session_longest,
    })
}

struct RoomAgg {
    platform: String,
    room_id: String,
    user_name: String,
    avatar: String,
    cover: String,
    ms: u64,
    visits: u64,
    watched_days: u32,
    first_day: String,
}

impl RoomAgg {
    fn stat(&self) -> RoomStat {
        RoomStat {
            platform: self.platform.clone(),
            room_id: self.room_id.clone(),
            user_name: self.user_name.clone(),
            avatar: self.avatar.clone(),
            cover: self.cover.clone(),
            ms: self.ms,
            visits: self.visits,
        }
    }
}

/// 本期有观看的房间及其历史首看日一次算齐。
/// 本期房间汇总：本期聚合走 `idx_daily_day` 范围扫描，历史首看日按主键前缀分组，
/// 房间资料取 `rooms` 表。
fn room_aggs(conn: &Connection, start: &str, end: &str) -> Result<Vec<RoomAgg>, String> {
    let mut meta: HashMap<(String, String), (String, String, String)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT platform, room_id, COALESCE(user_name, ''), COALESCE(avatar, ''), COALESCE(cover, '')
                 FROM rooms",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                let key = (row.get::<_, String>(0)?, row.get::<_, String>(1)?);
                let info = (
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                );
                Ok((key, info))
            })
            .map_err(db_error)?;
        for row in rows {
            let (key, info) = row.map_err(db_error)?;
            meta.insert(key, info);
        }
    }
    let mut first: HashMap<(String, String), String> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT platform, room_id, MIN(day) FROM daily GROUP BY platform, room_id")
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    (row.get::<_, String>(0)?, row.get::<_, String>(1)?),
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(db_error)?;
        for row in rows {
            let (key, day) = row.map_err(db_error)?;
            first.insert(key, day);
        }
    }
    let mut stmt = conn
        .prepare(
            "SELECT platform, room_id, SUM(ms), SUM(visits), COUNT(DISTINCT day)
             FROM daily
             WHERE day >= ?1 AND day <= ?2
             GROUP BY platform, room_id
             HAVING SUM(ms) > 0 OR SUM(visits) > 0",
        )
        .map_err(db_error)?;
    let rows = stmt
        .query_map(params![start, end], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(db_error)?;
    let mut out = Vec::new();
    for row in rows {
        let (platform, room_id, ms, visits, watched_days) = row.map_err(db_error)?;
        let key = (platform.clone(), room_id.clone());
        let (user_name, avatar, cover) = meta.remove(&key).unwrap_or_default();
        out.push(RoomAgg {
            platform,
            room_id,
            user_name,
            avatar,
            cover,
            ms: ms_u64(ms),
            visits: ms_u64(visits),
            watched_days: count_u32(watched_days),
            first_day: first.remove(&key).unwrap_or_default(),
        });
    }
    Ok(out)
}

/// 最长连续观看天数：输入按日期升序的有效观看日。
fn longest_streak(days: &[DayStat]) -> (u32, String, String) {
    let parsed: Vec<(NaiveDate, &str)> = days
        .iter()
        .filter_map(|item| {
            NaiveDate::parse_from_str(&item.day, "%Y-%m-%d")
                .ok()
                .map(|date| (date, item.day.as_str()))
        })
        .collect();
    let mut best = 0u32;
    let mut best_start = String::new();
    let mut best_end = String::new();
    let mut run = 0u32;
    let mut run_start: Option<(NaiveDate, &str)> = None;
    let mut previous: Option<NaiveDate> = None;
    for (date, text) in parsed {
        if previous.is_some_and(|prev| date - prev == chrono::Duration::days(1)) {
            run += 1;
        } else {
            run = 1;
            run_start = Some((date, text));
        }
        if run > best {
            best = run;
            best_start = run_start.map(|(_, value)| value.to_string()).unwrap_or_default();
            best_end = text.to_string();
        }
        previous = Some(date);
    }
    (best, best_start, best_end)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::prepare_connection;
    use chrono::TimeZone;

    fn memory_db() -> Connection {
        let mut conn = Connection::open_in_memory().expect("内存数据库");
        prepare_connection(&mut conn, None).expect("初始化表");
        conn
    }

    fn local_noon(year: i32, month: u32, day: u32) -> i64 {
        Local
            .with_ymd_and_hms(year, month, day, 12, 0, 0)
            .single()
            .expect("本地时间")
            .timestamp_millis()
    }

    fn seed(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO rooms (platform, room_id, user_name, avatar, cover, area, total_ms, visits, last_at) VALUES
                 ('bilibili', '1', '主播甲', 'https://img/avatar1.jpg', 'https://img/1.jpg', '网游', 7200000, 3, 1),
                 ('douyu', '2', '主播乙', '', '', '', 1800000, 1, 1),
                 ('huya', '3', '主播丙', '', '', '手游', 600000, 1, 1);
             INSERT INTO daily (platform, room_id, day, device, ms, visits) VALUES
                 ('bilibili', '1', '2026-01-05', 'dev-local', 3600000, 2),
                 ('bilibili', '1', '2026-01-06', 'dev-local', 3600000, 1),
                 ('douyu', '2', '2026-02-10', 'dev-other', 1800000, 1),
                 ('huya', '3', '2025-12-31', 'dev-local', 600000, 1),
                 ('huya', '3', '2026-03-01', 'dev-local', 0, 1);
             INSERT INTO hourly (platform, room_id, day, hour, device, ms, visits) VALUES
                 ('bilibili', '1', '2026-01-05', 23, 'dev-local', 1800000, 2),
                 ('bilibili', '1', '2026-01-06', 9, 'dev-local', 3600000, 1),
                 ('douyu', '2', '2026-02-10', 20, 'dev-other', 1800000, 1);
             INSERT INTO areas (platform, area, total_ms, visits, last_at) VALUES
                 ('bilibili', '网游', 7200000, 3, 1),
                 ('huya', '手游', 600000, 1, 1);
             INSERT INTO area_daily (platform, area, day, device, ms, visits) VALUES
                 ('bilibili', '网游', '2026-01-05', 'dev-local', 3600000, 2),
                 ('bilibili', '网游', '2026-01-06', 'dev-local', 3600000, 1),
                 ('huya', '手游', '2025-12-31', 'dev-local', 600000, 1),
                 ('huya', '手游', '2026-03-01', 'dev-local', 0, 1);",
        )
        .expect("种子数据");
        for (platform, room_id, device, at, ms) in [
            ("bilibili", "1", "dev-local", local_noon(2026, 1, 5), 5_400_000i64),
            ("bilibili", "1", "dev-local", local_noon(2026, 1, 6), 1_800_000),
            ("douyu", "2", "dev-other", local_noon(2026, 2, 10), 1_800_000),
        ] {
            conn.execute(
                "INSERT INTO sessions (platform, room_id, device, started_at, ms) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![platform, room_id, device, at, ms],
            )
            .expect("种子会话");
        }
    }

    fn spec(period: &str) -> PeriodSpec {
        parse_period(period).expect("期间")
    }

    #[test]
    fn 年度报告聚合总览排行与纪录() {
        let conn = memory_db();
        seed(&conn);
        let today = NaiveDate::from_ymd_opt(2026, 12, 20).expect("今天");
        let report = load_of(&conn, &spec("2026"), today).expect("年度报告");
        assert_eq!(report.kind, "year");
        assert_eq!(report.start_day, "2026-01-01");
        assert_eq!(report.end_day, "2026-12-31");
        assert_eq!(report.days_in_period, 365);
        assert_eq!(report.elapsed_days, 354);
        assert_eq!(report.total_ms, 9_000_000);
        assert_eq!(report.total_visits, 5);
        assert_eq!(report.active_days, 4);
        assert_eq!(report.room_count, 3);
        assert_eq!(report.avg_daily_ms, 2_250_000);
        assert_eq!((report.prev_ms, report.prev_visits, report.prev_active_days), (600_000, 1, 1));

        assert_eq!(report.platforms.len(), 3);
        assert_eq!(report.platforms[0].platform, "bilibili");
        assert_eq!(report.platforms[0].ms, 7_200_000);
        assert_eq!(report.platforms[0].rooms, 1);

        assert_eq!(report.top_rooms.len(), 3);
        assert_eq!(report.top_rooms[0].room_id, "1");
        assert_eq!(report.top_rooms[0].avatar, "https://img/avatar1.jpg");
        assert_eq!(report.days.len(), 4);
        assert_eq!(report.weekdays[0], 3_600_000, "2026-01-05 是周一");
        assert_eq!(report.hours[23], 1_800_000);
        assert_eq!(report.hour_visits[23], 2);
        assert_eq!(report.areas.len(), 2);
        assert_eq!(report.areas[0].area, "网游");
        assert_eq!(report.devices.len(), 2);
        assert_eq!(report.devices[0].device, "dev-local");

        assert_eq!(report.new_room_count, 2, "2026 年新看 douyu 与 bilibili；huya 在 2025 年已看过");
        assert_eq!(report.new_rooms[0].room_id, "1");
        assert_eq!(report.companion.as_ref().expect("陪伴最久").room_id, "3");
        assert_eq!(report.companion.as_ref().expect("陪伴最久").first_day, "2025-12-31");
        assert_eq!(report.companion.as_ref().expect("陪伴最久").avatar, "");
        assert_eq!(report.longest_streak, 2);
        assert_eq!(report.longest_streak_start, "2026-01-05");
        assert_eq!(report.longest_streak_end, "2026-01-06");
        assert_eq!(report.session_count, 3);
        assert_eq!(report.session_avg_ms, 3_000_000);
        assert_eq!(report.session_longest.as_ref().expect("最长会话").ms, 5_400_000);
    }

    #[test]
    fn 月度报告只含当月并对比上月() {
        let conn = memory_db();
        seed(&conn);
        let today = NaiveDate::from_ymd_opt(2026, 3, 1).expect("今天");
        let report = load_of(&conn, &spec("2026-02"), today).expect("月度报告");
        assert_eq!(report.kind, "month");
        assert_eq!(report.start_day, "2026-02-01");
        assert_eq!(report.end_day, "2026-02-28");
        assert_eq!(report.days_in_period, 28);
        assert_eq!(report.elapsed_days, 28);
        assert_eq!(report.total_ms, 1_800_000);
        assert_eq!(report.active_days, 1);
        assert_eq!(report.room_count, 1);
        assert_eq!(report.platforms[0].platform, "douyu");
        assert_eq!((report.prev_ms, report.prev_active_days), (7_200_000, 2));
        assert_eq!(report.hours[20], 1_800_000);
        assert_eq!(report.areas.len(), 0, "空分区不计入分区排行");
        assert_eq!(report.session_count, 1);
        assert_eq!(report.longest_streak, 1);
        assert_eq!(report.new_room_count, 1);
        assert_eq!(report.companion.as_ref().expect("陪伴最久").room_id, "2");
    }

    #[test]
    fn 同一主播换分区后报告分属各自分区() {
        let conn = memory_db();
        conn.execute_batch(
            "INSERT INTO rooms (platform, room_id, user_name, cover, area, total_ms, visits, last_at)
             VALUES ('bilibili', '9', '主播', '', 'B分区', 3000, 2, 10);
             INSERT INTO daily (platform, room_id, day, device, ms, visits) VALUES
                 ('bilibili', '9', '2026-04-01', 'dev', 1000, 1),
                 ('bilibili', '9', '2026-04-02', 'dev', 2000, 1);
             INSERT INTO areas (platform, area, total_ms, visits, last_at) VALUES
                 ('bilibili', 'A分区', 1000, 1, 5),
                 ('bilibili', 'B分区', 2000, 1, 10);
             INSERT INTO area_daily (platform, area, day, device, ms, visits) VALUES
                 ('bilibili', 'A分区', '2026-04-01', 'dev', 1000, 1),
                 ('bilibili', 'B分区', '2026-04-02', 'dev', 2000, 1);",
        )
        .expect("种子");
        let report = load_of(
            &conn,
            &spec("2026-04"),
            NaiveDate::from_ymd_opt(2026, 4, 30).expect("今天"),
        )
        .expect("月报");
        assert_eq!(report.areas.len(), 2);
        assert_eq!(report.areas[0].area, "B分区");
        assert_eq!(report.areas[0].ms, 2000);
        assert_eq!(report.areas[1].area, "A分区");
        assert_eq!(report.areas[1].ms, 1000);
    }

    #[test]
    fn 无数据月份返回空结构() {
        let conn = memory_db();
        seed(&conn);
        let today = NaiveDate::from_ymd_opt(2026, 6, 1).expect("今天");
        let report = load_of(&conn, &spec("2026-05"), today).expect("空月份");
        assert_eq!(report.total_ms, 0);
        assert!(report.platforms.is_empty());
        assert!(report.top_rooms.is_empty());
        assert!(report.companion.is_none());
        assert!(report.session_longest.is_none());
        assert_eq!(report.longest_streak, 0);
    }

    #[test]
    fn 可用期按有数据的月份与年份倒序返回() {
        let conn = memory_db();
        seed(&conn);
        let periods = periods_of(&conn).expect("可用期");
        assert_eq!(
            periods.months,
            vec![
                "2026-03".to_string(),
                "2026-02".to_string(),
                "2026-01".to_string(),
                "2025-12".to_string()
            ]
        );
        assert_eq!(periods.years, vec!["2026".to_string(), "2025".to_string()]);
    }

    #[test]
    fn 非法期间格式被拒绝() {
        for bad in ["", "202", "2026-1", "2026-13", "abcd", "2026/01", "1999"] {
            assert!(parse_period(bad).is_err(), "{bad} 应被拒绝");
        }
    }

    #[test]
    fn 年度截止日期按整年取数() {
        let conn = memory_db();
        conn.execute_batch(
            "INSERT INTO rooms (platform, room_id, user_name, cover, area, total_ms, visits, last_at)
             VALUES ('bilibili', '1', '主播', '', '', 0, 0, 0);
             INSERT INTO daily (platform, room_id, day, device, ms, visits)
             VALUES ('bilibili', '1', '2026-12-20', 'dev', 3600000, 1);",
        )
        .expect("种子");
        // 12 月 15 日推出时 12 月下旬尚未发生；数据仍按整年范围查询，12 月 20 日写入后立即计入。
        let report = load_of(
            &conn,
            &spec("2026"),
            NaiveDate::from_ymd_opt(2026, 12, 15).expect("今天"),
        )
        .expect("年度报告");
        assert_eq!(report.total_ms, 3_600_000);
        assert_eq!(report.end_day, "2026-12-31");
    }
}
