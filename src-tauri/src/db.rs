//! 本机 SQLite 存储：连接复用、表结构与整库清空。
//! 表结构约定见 `docs/sqlite.md`；统计与观看记录分别由 `stats.rs`、`history.rs` 读写。
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, TransactionBehavior};
use serde_json::Value;

static CONNECTION: Mutex<Option<Connection>> = Mutex::new(None);
const DB_FILE: &str = "stats.db";
const LEGACY_JSON: &str = "stats.json";
/// 第 2 版：新增 `areas`、`area_daily` 分区统计表，`sessions` 增加 `area` 列并改自然主键。
const SCHEMA_VERSION: i64 = 2;

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS rooms (
    platform  TEXT    NOT NULL,
    room_id   TEXT    NOT NULL,
    user_name TEXT    NOT NULL DEFAULT '',
    avatar    TEXT    NOT NULL DEFAULT '',
    cover     TEXT    NOT NULL DEFAULT '',
    area      TEXT    NOT NULL DEFAULT '',
    total_ms  INTEGER NOT NULL DEFAULT 0 CHECK (total_ms >= 0),
    visits    INTEGER NOT NULL DEFAULT 0 CHECK (visits >= 0),
    last_at   INTEGER NOT NULL DEFAULT 0 CHECK (last_at >= 0),
    PRIMARY KEY (platform, room_id)
) WITHOUT ROWID;
"#;

/// 分区统计表：v1 升 v2 时单独执行，首次建库也走这里。
const AREA_SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS areas (
    platform TEXT    NOT NULL,
    area     TEXT    NOT NULL,
    total_ms INTEGER NOT NULL DEFAULT 0 CHECK (total_ms >= 0),
    visits   INTEGER NOT NULL DEFAULT 0 CHECK (visits >= 0),
    last_at  INTEGER NOT NULL DEFAULT 0 CHECK (last_at >= 0),
    PRIMARY KEY (platform, area)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS area_daily (
    platform TEXT    NOT NULL,
    area     TEXT    NOT NULL,
    day      TEXT    NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    device   TEXT    NOT NULL DEFAULT '',
    ms       INTEGER NOT NULL DEFAULT 0 CHECK (ms >= 0),
    visits   INTEGER NOT NULL DEFAULT 0 CHECK (visits >= 0),
    PRIMARY KEY (platform, area, day, device),
    FOREIGN KEY (platform, area) REFERENCES areas(platform, area) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_area_daily_day ON area_daily(day);
CREATE INDEX IF NOT EXISTS idx_area_daily_device_day ON area_daily(device, day);
"#;

const REST_SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS daily (
    platform TEXT    NOT NULL,
    room_id  TEXT    NOT NULL,
    day      TEXT    NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    device   TEXT    NOT NULL DEFAULT '',
    ms       INTEGER NOT NULL DEFAULT 0 CHECK (ms >= 0),
    visits   INTEGER NOT NULL DEFAULT 0 CHECK (visits >= 0),
    PRIMARY KEY (platform, room_id, day, device),
    FOREIGN KEY (platform, room_id) REFERENCES rooms(platform, room_id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_daily_day ON daily(day);
CREATE INDEX IF NOT EXISTS idx_daily_device_day ON daily(device, day);

CREATE TABLE IF NOT EXISTS hourly (
    platform TEXT    NOT NULL,
    room_id  TEXT    NOT NULL,
    day      TEXT    NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    hour     INTEGER NOT NULL CHECK (hour BETWEEN 0 AND 23),
    device   TEXT    NOT NULL DEFAULT '',
    ms       INTEGER NOT NULL DEFAULT 0 CHECK (ms >= 0),
    visits   INTEGER NOT NULL DEFAULT 0 CHECK (visits >= 0),
    PRIMARY KEY (platform, room_id, day, hour, device),
    FOREIGN KEY (platform, room_id) REFERENCES rooms(platform, room_id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_hourly_day ON hourly(day, hour);

CREATE TABLE IF NOT EXISTS sessions (
    platform   TEXT    NOT NULL,
    room_id    TEXT    NOT NULL,
    device     TEXT    NOT NULL DEFAULT '',
    started_at INTEGER NOT NULL CHECK (started_at >= 0),
    ms         INTEGER NOT NULL DEFAULT 0 CHECK (ms >= 0),
    area       TEXT    NOT NULL DEFAULT '',
    PRIMARY KEY (platform, room_id, device, started_at),
    FOREIGN KEY (platform, room_id) REFERENCES rooms(platform, room_id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at);
CREATE INDEX IF NOT EXISTS idx_sessions_room ON sessions(platform, room_id, device, started_at DESC);

CREATE TABLE IF NOT EXISTS history (
    platform   TEXT    NOT NULL,
    room_id    TEXT    NOT NULL,
    title      TEXT    NOT NULL DEFAULT '',
    user_name  TEXT    NOT NULL DEFAULT '',
    avatar     TEXT    NOT NULL DEFAULT '',
    cover      TEXT    NOT NULL DEFAULT '',
    online     INTEGER NOT NULL DEFAULT 0 CHECK (online >= 0),
    area       TEXT    NOT NULL DEFAULT '',
    device     TEXT    NOT NULL DEFAULT '',
    watched_at INTEGER NOT NULL DEFAULT 0 CHECK (watched_at >= 0),
    PRIMARY KEY (platform, room_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_history_watched ON history(watched_at DESC);
"#;

fn connection_guard() -> MutexGuard<'static, Option<Connection>> {
    CONNECTION.lock().unwrap_or_else(|poison| poison.into_inner())
}

/// 所有数据库读写都走这里：进程内复用一条连接，省去每次建连与 PRAGMA 的开销。
pub(crate) fn with_db<T>(
    work: impl FnOnce(&mut Connection) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = connection_guard();
    if guard.is_none() {
        let path = db_path().ok_or_else(|| "当前平台没有数据存储目录".to_string())?;
        let legacy = legacy_path_for(&path);
        *guard = Some(open_connection(&path, Some(&legacy))?);
    }
    work(guard.as_mut().expect("数据库连接已初始化"))
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn db_error(error: rusqlite::Error) -> String {
    format!("数据库错误：{error}")
}

pub(crate) fn db_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        Some(crate::paths::data_root().join(DB_FILE))
    }
    #[cfg(target_os = "android")]
    {
        crate::android::files_dir().map(|dir| dir.join(DB_FILE))
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        Some(std::env::temp_dir().join("starveil").join(DB_FILE))
    }
}

pub(crate) fn legacy_path_for(db: &Path) -> PathBuf {
    db.with_file_name(LEGACY_JSON)
}

pub(crate) fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

pub(crate) fn open_connection(path: &Path, legacy_json: Option<&Path>) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建数据目录失败：{error}"))?;
    }
    let mut conn = Connection::open(path).map_err(|error| format!("打开数据库失败：{error}"))?;
    prepare_connection(&mut conn, legacy_json)?;
    Ok(conn)
}

pub(crate) fn prepare_connection(
    conn: &mut Connection,
    legacy_json: Option<&Path>,
) -> Result<(), String> {
    conn.busy_timeout(Duration::from_millis(5000))
        .map_err(|error| format!("设置数据库超时失败：{error}"))?;
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
        .map_err(|error| format!("初始化数据库失败：{error}"))?;
    // 预编译语句缓存跟随连接复用，常用写入语句不必每次重新解析。
    conn.set_prepared_statement_cache_capacity(32);
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|error| format!("读取数据库版本失败：{error}"))?;
    if version == SCHEMA_VERSION {
        // 0.14.1 未发布期间本机开发版写过同号 v2 库（只有头像列，无分区表），按缺少的分区结构补齐。
        if !table_exists(conn, "areas")? {
            migrate_to_v2(conn, false)?;
        }
        return Ok(());
    }
    if version == 0 {
        init_schema(conn, legacy_json)?;
        return Ok(());
    }
    if version == 1 {
        migrate_v1(conn)?;
        return Ok(());
    }
    Err(format!(
        "数据库版本 {version} 不受支持（当前支持到 {SCHEMA_VERSION}），请更新应用"
    ))
}

/// 首次建库：建表、导入旧 `stats.json` 并写入当前版本号。
fn init_schema(conn: &mut Connection, legacy_json: Option<&Path>) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("初始化数据库失败：{error}"))?;
    for sql in [SCHEMA_SQL, AREA_SCHEMA_SQL, REST_SCHEMA_SQL] {
        tx.execute_batch(sql)
            .map_err(|error| format!("创建数据表失败：{error}"))?;
    }
    crate::stats::import_legacy(&tx, legacy_json)?;
    crate::stats::backfill_areas(&tx)?;
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)
        .map_err(|error| format!("写入数据库版本失败：{error}"))?;
    tx.commit()
        .map_err(|error| format!("初始化数据库失败：{error}"))
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [table],
        |row| row.get::<_, i64>(0),
    )
    .map(|count| count > 0)
    .map_err(|error| format!("读取数据表失败：{error}"))
}

/// v1 升级到 v2：补头像列，再补分区表、会话分区并回填。
fn migrate_v1(conn: &mut Connection) -> Result<(), String> {
    migrate_to_v2(conn, true)
}

/// 补齐 v2 结构：建分区表、重建带 `area` 自然主键的会话表并按现有分区回填。
fn migrate_to_v2(conn: &mut Connection, add_avatar: bool) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("升级数据库失败：{error}"))?;
    if add_avatar {
        for table in ["rooms", "history"] {
            tx.execute(
                &format!("ALTER TABLE {table} ADD COLUMN avatar TEXT NOT NULL DEFAULT ''"),
                [],
            )
            .map_err(|error| format!("升级数据表 {table} 失败：{error}"))?;
        }
    }
    tx.execute_batch(AREA_SCHEMA_SQL)
        .map_err(|error| format!("创建分区统计表失败：{error}"))?;
    // 会话改自然主键并补分区：旧会话按房间当前分区回填，后续观看时长仍能归到分区。
    let has_session_area: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('sessions') WHERE name = 'area'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("读取会话表结构失败：{error}"))?;
    if has_session_area == 0 {
        tx.execute_batch(
            "CREATE TABLE sessions_v2 (
                 platform TEXT NOT NULL, room_id TEXT NOT NULL, device TEXT NOT NULL DEFAULT '',
                 started_at INTEGER NOT NULL CHECK (started_at >= 0),
                 ms INTEGER NOT NULL DEFAULT 0 CHECK (ms >= 0),
                 area TEXT NOT NULL DEFAULT '',
                 PRIMARY KEY (platform, room_id, device, started_at),
                 FOREIGN KEY (platform, room_id) REFERENCES rooms(platform, room_id) ON DELETE CASCADE
             ) WITHOUT ROWID;
             INSERT OR IGNORE INTO sessions_v2 (platform, room_id, device, started_at, ms, area)
             SELECT s.platform, s.room_id, s.device, s.started_at,
                    CASE WHEN s.ms > 0 THEN s.ms ELSE 0 END,
                    COALESCE((SELECT r.area FROM rooms r
                              WHERE r.platform = s.platform AND r.room_id = s.room_id), '')
             FROM sessions s;
             DROP TABLE sessions;
             ALTER TABLE sessions_v2 RENAME TO sessions;
             CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at);
             CREATE INDEX IF NOT EXISTS idx_sessions_room
                 ON sessions(platform, room_id, device, started_at DESC);",
        )
        .map_err(|error| format!("升级数据表 sessions 失败：{error}"))?;
    }
    crate::stats::backfill_areas(&tx)?;
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)
        .map_err(|error| format!("写入数据库版本失败：{error}"))?;
    tx.commit()
        .map_err(|error| format!("升级数据库失败：{error}"))
}

/// 清除本机信息：关闭连接并删除数据库、WAL/SHM 与迁移前的旧 `stats.json`。
pub(crate) fn clear_all() -> Result<(), String> {
    let Some(db) = db_path() else {
        return Ok(());
    };
    // 先断开缓存的连接，避免文件被占用或 WAL 在删除后写回。
    drop(connection_guard().take());
    crate::report::invalidate();
    let legacy = legacy_path_for(&db);
    clear_files(&db, &legacy)
}

fn clear_files(db: &Path, legacy: &Path) -> Result<(), String> {
    for path in [
        db.to_path_buf(),
        sidecar(db, "-wal"),
        sidecar(db, "-shm"),
        sidecar(db, "-journal"),
    ] {
        remove_file(&path, "清理数据库文件失败")?;
    }
    remove_file(legacy, "清理旧统计文件失败")
}

pub(crate) fn remove_file(path: &Path, label: &str) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("{label}：{error}")),
    }
}

pub(crate) fn clamp_u64(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

pub(crate) fn json_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        _ => String::new(),
    }
}

/// 与 JS `String(value || '')` 对齐：假值一律当空串。
pub(crate) fn truthy_text(value: Option<&Value>) -> String {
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
pub(crate) fn json_num(value: Option<&Value>) -> u64 {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "starveil-db-{tag}-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("创建临时目录");
        dir
    }

    #[test]
    fn 新建数据库包含全部统计表与观看记录表() {
        let dir = temp_dir("schema");
        let db_path = dir.join("stats.db");
        let conn = open_connection(&db_path, None).expect("建库");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("版本");
        assert_eq!(version, SCHEMA_VERSION);
        for table in ["rooms", "areas", "area_daily", "daily", "hourly", "sessions", "history"] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .expect("表存在");
            assert_eq!(exists, 1, "{table} 表存在");
        }
        let area: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('rooms') WHERE name IN ('area', 'avatar')",
                [],
                |row| row.get(0),
            )
            .expect("rooms.area/avatar 列");
        assert_eq!(area, 2);
        let session_area: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('sessions') WHERE name = 'area'",
                [],
                |row| row.get(0),
            )
            .expect("sessions.area 列");
        assert_eq!(session_area, 1);
        drop(conn);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn v1数据库升级到v2补头像列并回填分区统计() {
        let dir = temp_dir("migrate-v1");
        let db_path = dir.join("stats.db");
        {
            let conn = Connection::open(&db_path).expect("建 v1 库");
            conn.execute_batch(
                "CREATE TABLE rooms (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL,
                     user_name TEXT NOT NULL DEFAULT '', cover TEXT NOT NULL DEFAULT '',
                     area TEXT NOT NULL DEFAULT '', total_ms INTEGER NOT NULL DEFAULT 0,
                     visits INTEGER NOT NULL DEFAULT 0, last_at INTEGER NOT NULL DEFAULT 0,
                     PRIMARY KEY (platform, room_id)) WITHOUT ROWID;
                 CREATE TABLE daily (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL, day TEXT NOT NULL,
                     device TEXT NOT NULL DEFAULT '', ms INTEGER NOT NULL DEFAULT 0,
                     visits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (platform, room_id, day, device)) WITHOUT ROWID;
                 CREATE TABLE hourly (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL, day TEXT NOT NULL,
                     hour INTEGER NOT NULL, device TEXT NOT NULL DEFAULT '', ms INTEGER NOT NULL DEFAULT 0,
                     visits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (platform, room_id, day, hour, device)) WITHOUT ROWID;
                 CREATE TABLE history (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL,
                     title TEXT NOT NULL DEFAULT '', user_name TEXT NOT NULL DEFAULT '',
                     cover TEXT NOT NULL DEFAULT '', online INTEGER NOT NULL DEFAULT 0,
                     area TEXT NOT NULL DEFAULT '', device TEXT NOT NULL DEFAULT '',
                     watched_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (platform, room_id)) WITHOUT ROWID;
                 CREATE TABLE sessions (
                     id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, room_id TEXT NOT NULL,
                     device TEXT NOT NULL DEFAULT '', started_at INTEGER NOT NULL, ms INTEGER NOT NULL DEFAULT 0);
                 INSERT INTO rooms (platform, room_id, user_name, cover, area, total_ms, visits, last_at)
                 VALUES ('bilibili', '1', '旧主播', 'https://img/c.jpg', '网游', 5000, 2, 100);
                 INSERT INTO daily (platform, room_id, day, device, ms, visits)
                 VALUES ('bilibili', '1', '2026-12-30', 'dev-a', 5000, 2);
                 INSERT INTO sessions (platform, room_id, device, started_at, ms)
                 VALUES ('bilibili', '1', 'dev-a', 50, 5000);
                 INSERT INTO history (platform, room_id, title, user_name, cover, online, area, device, watched_at)
                 VALUES ('bilibili', '1', '标题', '旧主播', 'https://img/c.jpg', 10, '网游', 'dev', 100);
                 PRAGMA user_version = 1;",
            )
            .expect("写入 v1 库");
        }
        let conn = open_connection(&db_path, None).expect("打开并升级");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("版本");
        assert_eq!(version, SCHEMA_VERSION);
        for table in ["rooms", "history"] {
            let avatar: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name = 'avatar'",
                    [table],
                    |row| row.get(0),
                )
                .expect("头像列");
            assert_eq!(avatar, 1, "{table} 补出头像列");
        }
        let (cover, avatar, visits): (String, String, i64) = conn
            .query_row(
                "SELECT cover, avatar, visits FROM rooms WHERE room_id = '1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("旧统计保留");
        assert_eq!((cover.as_str(), avatar.as_str(), visits), ("https://img/c.jpg", "", 2));
        let history_avatar: String = conn
            .query_row("SELECT avatar FROM history WHERE room_id = '1'", [], |row| row.get(0))
            .expect("旧记录保留");
        assert_eq!(history_avatar, "");
        let area: (String, i64, i64) = conn
            .query_row(
                "SELECT area, total_ms, visits FROM areas WHERE platform = 'bilibili'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("分区回填");
        assert_eq!((area.0.as_str(), area.1, area.2), ("网游", 5000, 2));
        let area_day: (String, i64, i64) = conn
            .query_row(
                "SELECT area, ms, visits FROM area_daily WHERE platform = 'bilibili' AND day = '2026-12-30'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("分区日明细回填");
        assert_eq!((area_day.0.as_str(), area_day.1, area_day.2), ("网游", 5000, 2));
        let session_area: String = conn
            .query_row("SELECT area FROM sessions WHERE room_id = '1'", [], |row| row.get(0))
            .expect("会话补分区");
        assert_eq!(session_area, "网游");
        drop(conn);
        // 再次打开已是最新版本，不会重复迁移。
        let conn = open_connection(&db_path, None).expect("再次打开");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("版本");
        assert_eq!(version, SCHEMA_VERSION);
        drop(conn);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 缺分区表的v2数据库打开时自动补齐() {
        let dir = temp_dir("repair-v2");
        let db_path = dir.join("stats.db");
        {
            let conn = Connection::open(&db_path).expect("建旧 v2 库");
            conn.execute_batch(
                "CREATE TABLE rooms (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL,
                     user_name TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT '',
                     cover TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '',
                     total_ms INTEGER NOT NULL DEFAULT 0, visits INTEGER NOT NULL DEFAULT 0,
                     last_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (platform, room_id)) WITHOUT ROWID;
                 CREATE TABLE daily (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL, day TEXT NOT NULL,
                     device TEXT NOT NULL DEFAULT '', ms INTEGER NOT NULL DEFAULT 0,
                     visits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (platform, room_id, day, device)) WITHOUT ROWID;
                 CREATE TABLE hourly (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL, day TEXT NOT NULL,
                     hour INTEGER NOT NULL, device TEXT NOT NULL DEFAULT '', ms INTEGER NOT NULL DEFAULT 0,
                     visits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (platform, room_id, day, hour, device)) WITHOUT ROWID;
                 CREATE TABLE sessions (
                     id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, room_id TEXT NOT NULL,
                     device TEXT NOT NULL DEFAULT '', started_at INTEGER NOT NULL, ms INTEGER NOT NULL DEFAULT 0);
                 CREATE TABLE history (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
                     user_name TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT '',
                     cover TEXT NOT NULL DEFAULT '', online INTEGER NOT NULL DEFAULT 0,
                     area TEXT NOT NULL DEFAULT '', device TEXT NOT NULL DEFAULT '',
                     watched_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (platform, room_id)) WITHOUT ROWID;
                 INSERT INTO rooms (platform, room_id, user_name, avatar, cover, area, total_ms, visits, last_at)
                 VALUES ('bilibili', '1', '主播', 'https://img/a.jpg', '', '网游', 5000, 2, 100);
                 INSERT INTO daily (platform, room_id, day, device, ms, visits)
                 VALUES ('bilibili', '1', '2026-12-30', 'dev-a', 5000, 2);
                 INSERT INTO sessions (platform, room_id, device, started_at, ms)
                 VALUES ('bilibili', '1', 'dev-a', 50, 5000);
                 PRAGMA user_version = 2;",
            )
            .expect("写入旧 v2 库");
        }
        let conn = open_connection(&db_path, None).expect("打开并补齐");
        assert!(table_exists(&conn, "areas").expect("检查分区表"));
        assert!(table_exists(&conn, "area_daily").expect("检查分区日表"));
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("版本");
        assert_eq!(version, SCHEMA_VERSION);
        let area: (String, i64) = conn
            .query_row(
                "SELECT area, total_ms FROM areas WHERE platform = 'bilibili'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("分区回填");
        assert_eq!((area.0.as_str(), area.1), ("网游", 5000));
        let session_area: String = conn
            .query_row("SELECT area FROM sessions WHERE room_id = '1'", [], |row| row.get(0))
            .expect("会话补分区");
        assert_eq!(session_area, "网游");
        let has_session_id: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('sessions') WHERE name = 'id'",
                [],
                |row| row.get(0),
            )
            .expect("会话列");
        assert_eq!(has_session_id, 0);
        drop(conn);
        // 再次打开已完整，不重复回填。
        let conn = open_connection(&db_path, None).expect("再次打开");
        let rooms: i64 = conn
            .query_row("SELECT total_ms FROM areas WHERE platform = 'bilibili'", [], |row| row.get(0))
            .expect("分区保留");
        assert_eq!(rooms, 5000);
        drop(conn);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 清除整库删除数据库与旧json() {
        let dir = temp_dir("clear-all");
        let db = dir.join("stats.db");
        let legacy = dir.join("stats.json");
        drop(open_connection(&db, Some(&legacy)).expect("建库"));
        fs::write(&legacy, "{}").expect("写旧统计");
        clear_files(&db, &legacy).expect("清除");
        assert!(!db.exists());
        assert!(!legacy.exists());
        fs::remove_dir_all(&dir).ok();
    }
}
