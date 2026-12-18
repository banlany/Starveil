//! 观看统计：按天、按设备记录时长与进房次数，落本机 `stats.json`。
//! 裁剪、时间范围聚合、关注排序指数与同步合并都在这里算，前端只拿结果。
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{Datelike, Duration as ChronoDuration, Local, LocalResult, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::Value;

static STORE_LOCK: Mutex<()> = Mutex::new(());
const STATS_DAY_LIMIT: i64 = 400; // 每个主播保留最近 400 天
const STATS_ROOM_LIMIT: usize = 300; // 最多统计 300 个主播
const STATS_BYTE_BUDGET: usize = (2.4 * 1024.0 * 1024.0) as usize; // 同步包体积余量
const DAY_MS: i64 = 86_400_000;
/// 关注排序指数：10 分钟观看折算一次进房，两者同量纲后取对数压缩。
const SCORE_UNIT_MS: f64 = 600_000.0;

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
    /// 旧数据没有分设备格子，读取时按本机设备兜底。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dev: Option<HashMap<String, DevCell>>,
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

fn store_lock() -> MutexGuard<'static, ()> {
    match STORE_LOCK.lock() {
        Ok(guard) => guard,
        Err(poison) => poison.into_inner(),
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0)
}

fn stats_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        Some(crate::paths::data_root().join("stats.json"))
    }
    #[cfg(target_os = "android")]
    {
        crate::android::files_dir().map(|dir| dir.join("stats.json"))
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        Some(std::env::temp_dir().join("starveil").join("stats.json"))
    }
}

fn read_stats(path: &Path) -> Stats {
    // 文件缺失或损坏都从空表重建，不阻塞播放与设置页。
    let Ok(text) = fs::read_to_string(path) else {
        return Stats::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn load_unlocked() -> Stats {
    stats_path()
        .map(|path| read_stats(&path))
        .unwrap_or_default()
}

fn save_unlocked(stats: &mut Stats, now: i64) -> Result<(), String> {
    let Some(path) = stats_path() else {
        return Err("当前平台没有统计存储目录".to_string());
    };
    trim_stats(stats, now);
    let mut text = serde_json::to_string(stats).map_err(|error| format!("统计序列化失败：{error}"))?;
    // 极端情况下（几百个主播 × 400 天）体积仍可能顶到上限，按最久未看逐个丢弃再试。
    while text.encode_utf16().count() > STATS_BYTE_BUDGET {
        let oldest = stats
            .rooms
            .iter()
            .min_by_key(|(_, room)| room.last_at)
            .map(|(key, _)| key.clone());
        let Some(oldest) = oldest else { break };
        stats.rooms.remove(&oldest);
        text = serde_json::to_string(stats).map_err(|error| format!("统计序列化失败：{error}"))?;
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建统计目录失败：{error}"))?;
    }
    fs::write(&path, text).map_err(|error| format!("写入统计失败：{error}"))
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

fn is_day_key(day: &str) -> bool {
    let bytes = day.as_bytes();
    bytes.len() == 10
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

/// 日键字典序与日期先后一致，比较日期不必逐条解析。
fn day_before(day: &str, cutoff_day: &str) -> bool {
    !is_day_key(day) || day < cutoff_day
}

fn local_midnight(date: NaiveDate) -> i64 {
    let Some(naive) = date.and_hms_opt(0, 0, 0) else {
        return 0;
    };
    match Local.from_local_datetime(&naive) {
        LocalResult::Single(dt) => dt.timestamp_millis(),
        LocalResult::Ambiguous(first, second) => {
            first.timestamp_millis().min(second.timestamp_millis())
        }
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

fn trim_stats(stats: &mut Stats, now: i64) {
    let cutoff_day = day_key(now - STATS_DAY_LIMIT * DAY_MS);
    for room in stats.rooms.values_mut() {
        room.daily.retain(|day, _| !day_before(day, &cutoff_day));
    }
    if stats.rooms.len() > STATS_ROOM_LIMIT {
        let mut keys: Vec<(String, u64)> = stats
            .rooms
            .iter()
            .map(|(key, room)| (key.clone(), room.last_at))
            .collect();
        keys.sort_by(|a, b| b.1.cmp(&a.1));
        for (key, _) in keys.into_iter().skip(STATS_ROOM_LIMIT) {
            stats.rooms.remove(&key);
        }
    }
}

/// 单日桶的合计：没选设备时用全部，选了就只累加选中的设备。
/// 旧数据没有 `dev` 段，按本机设备处理。
fn day_totals(day: &DayStats, picked: &HashSet<String>, local_id: &str) -> (u64, u64) {
    match day.dev.as_ref() {
        None => {
            if !picked.is_empty() && !picked.contains(local_id) {
                (0, 0)
            } else {
                (day.ms, day.visits)
            }
        }
        Some(dev) => {
            let mut ms = 0u64;
            let mut visits = 0u64;
            for (id, cell) in dev {
                if !picked.is_empty() && !picked.contains(id) {
                    continue;
                }
                ms = ms.saturating_add(cell.ms);
                visits = visits.saturating_add(cell.visits);
            }
            (ms, visits)
        }
    }
}

fn sync_day_totals(day: &mut DayStats) {
    if let Some(dev) = day.dev.as_ref() {
        let mut ms = 0u64;
        let mut visits = 0u64;
        for cell in dev.values() {
            ms = ms.saturating_add(cell.ms);
            visits = visits.saturating_add(cell.visits);
        }
        day.ms = ms;
        day.visits = visits;
    }
}

fn add_to_device(day: &mut DayStats, local_id: &str, add_ms: u64, add_visits: u64) {
    let dev = day.dev.get_or_insert_with(HashMap::new);
    let cell = dev.entry(local_id.to_string()).or_default();
    cell.ms = cell.ms.saturating_add(add_ms);
    cell.visits = cell.visits.saturating_add(add_visits);
    sync_day_totals(day);
}

fn ensure_room<'a>(
    stats: &'a mut Stats,
    platform: &str,
    room_id: &str,
    user_name: &str,
    cover: &str,
) -> &'a mut RoomStats {
    let key = format!("{platform}:{room_id}");
    let entry = stats.rooms.entry(key).or_insert_with(|| RoomStats {
        platform: platform.to_string(),
        room_id: room_id.to_string(),
        ..Default::default()
    });
    // 主播改名/换封面时让统计里的展示信息跟上，历史数据不回溯。
    if !user_name.is_empty() {
        entry.user_name = user_name.to_string();
    }
    if !cover.is_empty() {
        entry.cover = cover.to_string();
    }
    entry
}

/// 进房一次：点进次数 +1（按天也记一份）。
pub(crate) fn bump_visit(
    platform: &str,
    room_id: &str,
    user_name: &str,
    cover: &str,
    local_id: &str,
) -> Result<(), String> {
    if platform.is_empty() || room_id.is_empty() {
        return Ok(());
    }
    let _guard = store_lock();
    let mut stats = load_unlocked();
    let now = now_ms();
    let entry = ensure_room(&mut stats, platform, room_id, user_name, cover);
    entry.visits = entry.visits.saturating_add(1);
    entry.last_at = now.max(0) as u64;
    let day = day_key(now);
    let bucket = entry.daily.entry(day).or_default();
    add_to_device(bucket, local_id, 0, 1);
    save_unlocked(&mut stats, now)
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
    let value = ms as u64;
    let _guard = store_lock();
    let mut stats = load_unlocked();
    let now = now_ms();
    let key = format!("{platform}:{room_id}");
    // 没有进房记录说明 history 被清过，这里不新建条目——统计只跟随真实访问。
    let Some(entry) = stats.rooms.get_mut(&key) else {
        return Ok(());
    };
    entry.total_ms = entry.total_ms.saturating_add(value);
    entry.last_at = now.max(0) as u64;
    let day = day_key(now);
    let bucket = entry.daily.entry(day).or_default();
    add_to_device(bucket, local_id, value, 0);
    save_unlocked(&mut stats, now)
}

pub(crate) fn clear() -> Result<(), String> {
    let _guard = store_lock();
    let Some(path) = stats_path() else {
        return Ok(());
    };
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("清空统计失败：{error}")),
    }
}

/// 旧版统计存在 localStorage 的 `simple-live.stats.v2`：首次调用时转入文件。
/// 已有文件或内容无法解析时返回 `true`，前端据此清掉旧键；写盘失败返回错误供下次重试。
pub(crate) fn migrate_legacy(content: &str) -> Result<bool, String> {
    let _guard = store_lock();
    let Some(path) = stats_path() else {
        return Ok(false);
    };
    if path.exists() {
        return Ok(true);
    }
    let Ok(value) = serde_json::from_str::<Value>(content) else {
        return Ok(true);
    };
    let valid = value
        .as_object()
        .and_then(|object| object.get("rooms"))
        .is_some_and(Value::is_object);
    if !valid {
        return Ok(true);
    }
    let Ok(mut stats) = serde_json::from_value::<Stats>(value) else {
        return Ok(true);
    };
    save_unlocked(&mut stats, now_ms())?;
    Ok(true)
}

pub(crate) fn load_snapshot() -> Stats {
    let _guard = store_lock();
    load_unlocked()
}

fn merge_dev(found: &mut HashMap<String, (u64, u64)>, id: &str, ms: u64, visits: u64) {
    let entry = found.entry(id.to_string()).or_insert((0, 0));
    entry.0 = entry.0.saturating_add(ms);
    entry.1 = entry.1.saturating_add(visits);
}

fn collect_devices(
    stats: &Stats,
    start: i64,
    start_day: &str,
    local_id: &str,
) -> Vec<DeviceSummary> {
    let mut found: HashMap<String, (u64, u64)> = HashMap::new();
    for entry in stats.rooms.values() {
        for (day, bucket) in &entry.daily {
            if start != 0 && day_before(day, start_day) {
                continue;
            }
            match bucket.dev.as_ref() {
                None => merge_dev(&mut found, local_id, bucket.ms, bucket.visits),
                Some(dev) => {
                    for (id, cell) in dev {
                        if id.is_empty() {
                            continue;
                        }
                        merge_dev(&mut found, id, cell.ms, cell.visits);
                    }
                }
            }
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
    devices
}

/// 统计页查询：设备清单、筛选后仍有效的设备、当前时间范围的聚合一次返回。
pub(crate) fn stats_view(
    range: &str,
    device_ids: Vec<String>,
    local_id: &str,
) -> StatsView {
    let _guard = store_lock();
    let stats = load_unlocked();
    view_of(&stats, range, now_ms(), device_ids, local_id)
}

fn view_of(
    stats: &Stats,
    range: &str,
    now: i64,
    device_ids: Vec<String>,
    local_id: &str,
) -> StatsView {
    let start = range_start(range, now);
    let start_day = if start != 0 { day_key(start) } else { String::new() };
    let devices = collect_devices(&stats, start, &start_day, local_id);
    let available: HashSet<&str> = devices.iter().map(|device| device.id.as_str()).collect();
    let device_ids: Vec<String> = device_ids
        .into_iter()
        .filter(|id| available.contains(id.as_str()))
        .collect();
    let picked: HashSet<String> = device_ids.iter().cloned().collect();
    let mut active_days: HashSet<String> = HashSet::new();
    let mut rooms = Vec::new();
    let mut total_ms = 0u64;
    let mut total_visits = 0u64;
    for entry in stats.rooms.values() {
        let mut ms = 0u64;
        let mut visits = 0u64;
        for (day, bucket) in &entry.daily {
            if start != 0 && day_before(day, &start_day) {
                continue;
            }
            let (day_ms, day_visits) = day_totals(bucket, &picked, local_id);
            if day_ms == 0 && day_visits == 0 {
                continue;
            }
            ms = ms.saturating_add(day_ms);
            visits = visits.saturating_add(day_visits);
            active_days.insert(day.clone());
        }
        if ms == 0 && visits == 0 {
            continue;
        }
        total_ms = total_ms.saturating_add(ms);
        total_visits = total_visits.saturating_add(visits);
        rooms.push(RoomSummary {
            platform: entry.platform.clone(),
            room_id: entry.room_id.clone(),
            user_name: entry.user_name.clone(),
            cover: entry.cover.clone(),
            ms,
            visits,
            last_at: entry.last_at,
        });
    }
    rooms.sort_by(|a, b| b.ms.cmp(&a.ms).then_with(|| b.visits.cmp(&a.visits)));
    StatsView {
        range: range.to_string(),
        start,
        total_ms,
        total_visits,
        active_days: active_days.len(),
        rooms,
        devices,
        device_ids,
    }
}

/// 最近 `days` 天每个房间的活动指数，只算本机设备；`days <= 0` 表示本机全部记录。
pub(crate) fn follow_activity(days: f64, local_id: &str) -> HashMap<String, FollowActivity> {
    let _guard = store_lock();
    let stats = load_unlocked();
    activity_of(&stats, days, now_ms(), local_id)
}

fn activity_of(
    stats: &Stats,
    days: f64,
    now: i64,
    local_id: &str,
) -> HashMap<String, FollowActivity> {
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
    let picked: HashSet<String> = HashSet::from([local_id.to_string()]);
    let mut result = HashMap::new();
    for (key, entry) in &stats.rooms {
        let mut visits = 0u64;
        let mut ms = 0u64;
        for (day, bucket) in &entry.daily {
            // 按「日」存的数据：cutoff 当天整天计入，否则近 N 天会少一天。
            if cutoff != 0 && day_before(day, &cutoff_day) {
                continue;
            }
            let (day_ms, day_visits) = day_totals(bucket, &picked, local_id);
            visits = visits.saturating_add(day_visits);
            ms = ms.saturating_add(day_ms);
        }
        if visits == 0 && ms == 0 {
            continue;
        }
        let units = visits as f64 + ms as f64 / SCORE_UNIT_MS;
        result.insert(
            key.clone(),
            FollowActivity {
                score: units.max(0.0).ln_1p(),
                visits,
                minutes: (ms as f64 / 60_000.0).round() as i64,
            },
        );
    }
    result
}

fn json_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        _ => String::new(),
    }
}

/// 与 JS `String(value || '')` 对齐：假值一律当空串。
fn truthy_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => {
            if number.as_f64().unwrap_or(0.0) == 0.0 {
                String::new()
            } else {
                number.to_string()
            }
        }
        Some(Value::Bool(flag)) => {
            if *flag {
                "true".to_string()
            } else {
                String::new()
            }
        }
        _ => String::new(),
    }
}

/// 与 JS `Math.max(0, Number(value) || 0)` 对齐，非数字与负数都记 0。
fn json_num(value: Option<&Value>) -> u64 {
    let parsed = match value {
        Some(Value::Number(number)) => number.as_f64(),
        Some(Value::String(text)) => text.trim().parse::<f64>().ok(),
        Some(Value::Bool(flag)) => Some(if *flag { 1.0 } else { 0.0 }),
        _ => None,
    };
    match parsed {
        Some(number) if number.is_finite() && number > 0.0 => number.floor() as u64,
        _ => 0,
    }
}

/// 把同步包/备份里的统计合并进本机：按房间、按天一起看，冲突字段取较大值。
fn merge_into(merged: &mut Stats, incoming: &Value, local_id: &str) -> u64 {
    let Some(rooms) = incoming
        .as_object()
        .and_then(|object| object.get("rooms"))
        .and_then(Value::as_object)
    else {
        return 0;
    };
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
        let key = format!("{platform}:{room_id}");
        let target = merged.rooms.entry(key).or_insert_with(|| RoomStats {
            platform: platform.clone(),
            room_id: room_id.clone(),
            ..Default::default()
        });
        let user_name = truthy_text(entry.get("user_name"));
        if !user_name.is_empty() {
            target.user_name = user_name;
        }
        let cover = truthy_text(entry.get("cover"));
        if !cover.is_empty() {
            target.cover = cover;
        }
        target.total_ms = target.total_ms.max(json_num(entry.get("total_ms")));
        target.visits = target.visits.max(json_num(entry.get("visits")));
        target.last_at = target.last_at.max(json_num(entry.get("last_at")));
        if let Some(days) = entry.get("daily").and_then(Value::as_object) {
            for (day, value) in days {
                if !is_day_key(day) || !value.is_object() {
                    continue;
                }
                let current = target.daily.entry(day.clone()).or_default();
                if current.dev.is_none() {
                    current.dev = Some(HashMap::new());
                }
                // 带分设备格子就逐台取大值；旧包只有合计，按本机设备那一格记。
                let mut incoming_cells: Vec<(String, u64, u64)> = Vec::new();
                if let Some(dev) = value.get("dev").and_then(Value::as_object) {
                    for (id, cell) in dev {
                        let cell_ms = json_num(cell.get("ms"));
                        let cell_visits = json_num(cell.get("visits"));
                        incoming_cells.push((id.clone(), cell_ms, cell_visits));
                    }
                } else {
                    incoming_cells.push((
                        local_id.to_string(),
                        json_num(value.get("ms")),
                        json_num(value.get("visits")),
                    ));
                }
                let dev = current.dev.as_mut().expect("刚刚补过 dev");
                for (id, ms, visits) in incoming_cells {
                    if id.is_empty() {
                        continue;
                    }
                    let base = dev.entry(id).or_default();
                    base.ms = base.ms.max(ms);
                    base.visits = base.visits.max(visits);
                }
                sync_day_totals(current);
            }
        }
        touched += 1;
    }
    touched
}

fn merged_stats(existing: Stats, incoming: &Value, replace: bool, local_id: &str) -> (Stats, u64) {
    let mut merged = if replace { Stats::default() } else { existing };
    let touched = merge_into(&mut merged, incoming, local_id);
    (merged, touched)
}

fn valid_stats(incoming: &Value) -> bool {
    incoming
        .as_object()
        .and_then(|object| object.get("rooms"))
        .is_some_and(Value::is_object)
}

/// 导入/同步观看统计：`replace` 为 true 时以空表为底，等于用包里的统计整份替换本机那份。
pub(crate) fn merge_stats(
    incoming: &Value,
    replace: bool,
    local_id: &str,
) -> Result<u64, String> {
    if !valid_stats(incoming) {
        return Ok(0);
    }
    let _guard = store_lock();
    let (mut merged, touched) = merged_stats(load_unlocked(), incoming, replace, local_id);
    let now = now_ms();
    save_unlocked(&mut merged, now)?;
    Ok(touched)
}

/// 把没有分设备格子的旧日桶归到指定设备：互同步传输前调用，避免对端把它们算到自己名下。
pub(crate) fn bind_legacy_device(stats: &mut Stats, device_id: &str) {
    if device_id.is_empty() {
        return;
    }
    for room in stats.rooms.values_mut() {
        for day in room.daily.values_mut() {
            if day.dev.is_none() {
                day.dev = Some(HashMap::from([(
                    device_id.to_string(),
                    DevCell {
                        ms: day.ms,
                        visits: day.visits,
                    },
                )]));
            }
        }
    }
}

/// 局域网互同步：把对端统计并入本机，返回合并后的完整统计与本机主播数（供对端再并回去）。
/// 对端统计里缺分设备格子的旧日桶按对端设备 `remote_device_id` 记。
pub(crate) fn merge_incoming(
    incoming: &Value,
    remote_device_id: &str,
) -> Result<(Stats, usize), String> {
    if !valid_stats(incoming) {
        return Err("观看统计缺少 rooms 对象".to_string());
    }
    let _guard = store_lock();
    let (mut merged, _) = merged_stats(load_unlocked(), incoming, false, remote_device_id);
    let now = now_ms();
    save_unlocked(&mut merged, now)?;
    let rooms = merged.rooms.len();
    Ok((merged, rooms))
}

/// 把对端互同步返回的统计并回本机，返回合并后本机的主播总数。
pub(crate) fn merge_back(incoming: &Value, local_id: &str) -> Result<usize, String> {
    if !valid_stats(incoming) {
        return Err("观看统计缺少 rooms 对象".to_string());
    }
    let _guard = store_lock();
    let (mut merged, _) = merged_stats(load_unlocked(), incoming, false, local_id);
    let now = now_ms();
    save_unlocked(&mut merged, now)?;
    Ok(merged.rooms.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cell(ms: u64, visits: u64) -> DevCell {
        DevCell { ms, visits }
    }

    fn day(ms: u64, visits: u64, dev: &[(&str, u64, u64)]) -> DayStats {
        DayStats {
            ms,
            visits,
            dev: Some(
                dev.iter()
                    .map(|(id, ms, visits)| (id.to_string(), cell(*ms, *visits)))
                    .collect(),
            ),
        }
    }

    fn room(platform: &str, room_id: &str, last_at: u64, days: &[(&str, DayStats)]) -> RoomStats {
        RoomStats {
            platform: platform.to_string(),
            room_id: room_id.to_string(),
            user_name: format!("主播{room_id}"),
            total_ms: 0,
            visits: 0,
            last_at,
            daily: days
                .iter()
                .map(|(key, value)| (key.to_string(), value.clone()))
                .collect(),
            ..Default::default()
        }
    }

    #[test]
    fn day_key_and_before() {
        let noon = Local
            .with_ymd_and_hms(2026, 12, 18, 12, 0, 0)
            .single()
            .expect("本地时间");
        let key = day_key(noon.timestamp_millis());
        assert_eq!(key, "2026-12-18");
        assert!(day_before("2026-12-17", &key));
        assert!(!day_before("2026-12-18", &key));
        assert!(!day_before("2026-12-19", &key));
        // 非法日键按早于窗口处理，与前端正则判断一致。
        assert!(day_before("2026/12/19", &key));
        assert!(day_before("20261219", &key));
    }

    #[test]
    fn trim_keeps_window_and_room_limit() {
        let now = Local
            .with_ymd_and_hms(2026, 12, 18, 12, 0, 0)
            .single()
            .expect("本地时间")
            .timestamp_millis();
        let old_day = day_key(now - 401 * DAY_MS);
        let fresh_day = day_key(now);
        let mut stats = Stats::default();
        stats.rooms.insert(
            "bilibili:1".to_string(),
            room("bilibili", "1", 1, &[(&old_day, day(1000, 1, &[])), (&fresh_day, day(2000, 2, &[]))]),
        );
        trim_stats(&mut stats, now);
        let entry = stats.rooms.get("bilibili:1").unwrap();
        assert_eq!(entry.daily.len(), 1);
        assert!(entry.daily.contains_key(&fresh_day));

        let mut many = Stats::default();
        for index in 0..(STATS_ROOM_LIMIT + 5) {
            many.rooms.insert(
                format!("bilibili:{index}"),
                room("bilibili", &index.to_string(), index as u64, &[]),
            );
        }
        trim_stats(&mut many, now);
        assert_eq!(many.rooms.len(), STATS_ROOM_LIMIT);
        assert!(!many.rooms.contains_key("bilibili:0"));
        assert!(many.rooms.contains_key(&format!("bilibili:{}", STATS_ROOM_LIMIT + 4)));
    }

    #[test]
    fn day_totals_handles_legacy_and_device_filter() {
        let legacy = DayStats { ms: 5000, visits: 2, dev: None };
        let picked = HashSet::new();
        assert_eq!(day_totals(&legacy, &picked, "dev-local"), (5000, 2));
        let mut other = HashSet::new();
        other.insert("dev-other".to_string());
        assert_eq!(day_totals(&legacy, &other, "dev-local"), (0, 0));

        let modern = day(9000, 3, &[("dev-local", 4000, 2), ("dev-other", 5000, 1)]);
        assert_eq!(day_totals(&modern, &HashSet::new(), "dev-local"), (9000, 3));
        let mut local = HashSet::new();
        local.insert("dev-local".to_string());
        assert_eq!(day_totals(&modern, &local, "dev-local"), (4000, 2));
    }

    #[test]
    fn merge_old_bundle_and_take_max() {
        let existing = json!({
            "v": 2,
            "rooms": {
                "bilibili:1": {
                    "platform": "bilibili",
                    "room_id": "1",
                    "user_name": "旧名",
                    "cover": "",
                    "total_ms": 5000,
                    "visits": 3,
                    "last_at": 100,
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
                    "platform": "bilibili",
                    "room_id": "1",
                    "user_name": "新名",
                    "cover": "https://img/1.jpg",
                    "total_ms": 3000,
                    "visits": 5,
                    "last_at": 90,
                    "daily": {
                        "2026-12-18": { "ms": 3000, "visits": 4 },
                        "bad-day": { "ms": 9999, "visits": 9 }
                    }
                }
            }
        });
        let mut merged: Stats = serde_json::from_value(existing).unwrap();
        assert_eq!(merge_into(&mut merged, &incoming, "dev-local"), 1);
        let entry = merged.rooms.get("bilibili:1").unwrap();
        assert_eq!(entry.user_name, "新名");
        assert_eq!(entry.cover, "https://img/1.jpg");
        assert_eq!(entry.total_ms, 5000);
        assert_eq!(entry.visits, 5);
        assert_eq!(entry.last_at, 100);
        let bucket = entry.daily.get("2026-12-18").unwrap();
        // 旧包没有 dev 段：按本机设备取大值，合计重算。
        assert_eq!(bucket.visits, 4);
        assert_eq!(bucket.ms, 5000);
        assert!(!entry.daily.contains_key("bad-day"));
    }

    #[test]
    fn replace_merge_uses_only_incoming() {
        let incoming = json!({
            "rooms": {
                "douyu:2": {
                    "platform": "douyu",
                    "room_id": 2,
                    "user_name": "主播",
                    "daily": {
                        "2026-12-18": { "ms": 8000, "visits": 1, "dev": { "dev-a": { "ms": 8000, "visits": 1 } } }
                    },
                    "total_ms": 8000,
                    "visits": 1,
                    "last_at": 50
                }
            }
        });
        let mut existing = Stats::default();
        existing.rooms.insert(
            "bilibili:1".to_string(),
            room("bilibili", "1", 1, &[("2026-12-18", day(1000, 1, &[]))]),
        );
        let (merged, touched) = merged_stats(existing, &incoming, true, "dev-x");
        assert_eq!(touched, 1);
        assert!(!merged.rooms.contains_key("bilibili:1"));
        let entry = merged.rooms.get("douyu:2").unwrap();
        assert_eq!(entry.room_id, "2");
        assert_eq!(entry.daily["2026-12-18"].dev.as_ref().unwrap()["dev-a"].ms, 8000);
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
        let mut stats = Stats::default();
        stats.rooms.insert(
            "bilibili:1".to_string(),
            room(
                "bilibili",
                "1",
                10,
                &[
                    (today, day(9000, 3, &[("dev-local", 600_000, 3), ("dev-other", 4200, 2)])),
                    (old_day, day(5000, 1, &[("dev-local", 5000, 1)])),
                ],
            ),
        );
        stats.rooms.insert(
            "bilibili:2".to_string(),
            room("bilibili", "2", 20, &[(today, day(7000, 1, &[("dev-local", 7000, 1)]))]),
        );
        let view = view_of(&stats, "month", now, Vec::new(), "dev-local");
        assert_eq!(view.total_ms, 611_200);
        assert_eq!(view.total_visits, 6);
        assert_eq!(view.active_days, 1);
        assert_eq!(view.rooms.len(), 2);
        assert_eq!(view.rooms[0].room_id, "1");
        assert_eq!(view.devices.len(), 2);
        assert_eq!(view.devices[0].id, "dev-local");
        assert_eq!(view.devices[0].ms, 607_000);
        assert_eq!(view.devices[1].ms, 4200);

        // 只选其他设备：本机旧数据与设备筛选互不影响。
        let view = view_of(&stats, "all", now, vec!["dev-other".to_string(), "ghost".to_string()], "dev-local");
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
        let mut stats = Stats::default();
        stats.rooms.insert(
            "bilibili:1".to_string(),
            room(
                "bilibili",
                "1",
                1,
                &[(
                    &today,
                    day(9000, 3, &[("dev-local", 600_000, 3), ("dev-other", 4200, 2)]),
                )],
            ),
        );
        // 只有其他设备的数据不算本机活动。
        stats.rooms.insert(
            "bilibili:2".to_string(),
            room("bilibili", "2", 1, &[(&today, day(1000, 1, &[("dev-other", 1000, 1)]))]),
        );
        let map = activity_of(&stats, 7.0, now, "dev-local");
        let first = map.get("bilibili:1").unwrap();
        assert_eq!(first.visits, 3);
        assert_eq!(first.minutes, 10);
        assert!((first.score - 4.0f64.ln_1p()).abs() < 1e-9);
        assert!(!map.contains_key("bilibili:2"));
    }

    #[test]
    fn bind_legacy_device_fills_missing_cells_only() {
        let mut stats = Stats::default();
        stats.rooms.insert(
            "bilibili:1".to_string(),
            room(
                "bilibili",
                "1",
                1,
                &[
                    ("2026-12-17", DayStats { ms: 5000, visits: 2, dev: None }),
                    ("2026-12-18", day(9000, 3, &[("dev-local", 6000, 2), ("dev-other", 3000, 1)])),
                ],
            ),
        );
        bind_legacy_device(&mut stats, "dev-local");
        let entry = stats.rooms.get("bilibili:1").unwrap();
        let legacy = entry.daily.get("2026-12-17").unwrap().dev.as_ref().unwrap();
        assert_eq!(legacy.len(), 1);
        assert_eq!(legacy["dev-local"].ms, 5000);
        assert_eq!(legacy["dev-local"].visits, 2);
        let modern = entry.daily.get("2026-12-18").unwrap().dev.as_ref().unwrap();
        assert_eq!(modern.len(), 2);
        assert_eq!(modern["dev-other"].ms, 3000);
        // 空设备 id 不改动旧数据。
        let mut untouched = Stats::default();
        untouched.rooms.insert(
            "bilibili:1".to_string(),
            room("bilibili", "1", 1, &[("2026-12-17", DayStats { ms: 5000, visits: 2, dev: None })]),
        );
        bind_legacy_device(&mut untouched, "");
        assert!(untouched.rooms["bilibili:1"].daily["2026-12-17"].dev.is_none());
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
        let existing_a: Stats = serde_json::from_value(day_a.clone()).unwrap();
        let existing_b: Stats = serde_json::from_value(day_b.clone()).unwrap();
        // 对端（B）先并入 A 的统计，再把合并结果发回 A 并回。
        let (merged_b, _) = merged_stats(existing_b, &day_a, false, "dev-a");
        let reply = serde_json::to_value(&merged_b).unwrap();
        let (merged_a, _) = merged_stats(existing_a, &reply, false, "dev-a");
        for merged in [&merged_b, &merged_a] {
            assert_eq!(merged.rooms.len(), 3);
            assert!(merged.rooms.contains_key("bilibili:2"));
            assert!(merged.rooms.contains_key("douyu:3"));
            let shared = merged.rooms.get("bilibili:1").unwrap();
            let bucket = shared.daily.get("2026-12-18").unwrap();
            let dev = bucket.dev.as_ref().unwrap();
            assert_eq!(dev["dev-a"].ms, 60000);
            assert_eq!(dev["dev-a"].visits, 2);
            assert_eq!(dev["dev-b"].ms, 120000);
            assert_eq!(dev["dev-b"].visits, 3);
            assert_eq!(bucket.ms, 180000);
            assert_eq!(bucket.visits, 5);
        }
    }
}
