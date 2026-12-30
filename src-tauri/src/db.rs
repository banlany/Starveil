//! 本机 SQLite 存储：连接、表结构、版本迁移与整库清空。
//! 表结构约定见 `docs/sqlite.md`；统计与观看记录分别由 `stats.rs`、`history.rs` 读写。
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, TransactionBehavior};
use serde_json::Value;

static STORE_LOCK: Mutex<()> = Mutex::new(());
const DB_FILE: &str = "stats.db";
const LEGACY_JSON: &str = "stats.json";
const SCHEMA_VERSION: i64 = 3;

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS rooms (
    platform  TEXT    NOT NULL,
    room_id   TEXT    NOT NULL,
    user_name TEXT    NOT NULL DEFAULT '',
    cover     TEXT    NOT NULL DEFAULT '',
    area      TEXT    NOT NULL DEFAULT '',
    total_ms  INTEGER NOT NULL DEFAULT 0 CHECK (total_ms >= 0),
    visits    INTEGER NOT NULL DEFAULT 0 CHECK (visits >= 0),
    last_at   INTEGER NOT NULL DEFAULT 0 CHECK (last_at >= 0),
    PRIMARY KEY (platform, room_id)
) WITHOUT ROWID;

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
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    platform   TEXT    NOT NULL,
    room_id    TEXT    NOT NULL,
    device     TEXT    NOT NULL DEFAULT '',
    started_at INTEGER NOT NULL CHECK (started_at >= 0),
    ms         INTEGER NOT NULL DEFAULT 0 CHECK (ms >= 0),
    FOREIGN KEY (platform, room_id) REFERENCES rooms(platform, room_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at);
CREATE INDEX IF NOT EXISTS idx_sessions_room ON sessions(platform, room_id, device, started_at DESC);

CREATE TABLE IF NOT EXISTS history (
    platform   TEXT    NOT NULL,
    room_id    TEXT    NOT NULL,
    title      TEXT    NOT NULL DEFAULT '',
    user_name  TEXT    NOT NULL DEFAULT '',
    cover      TEXT    NOT NULL DEFAULT '',
    online     INTEGER NOT NULL DEFAULT 0 CHECK (online >= 0),
    area       TEXT    NOT NULL DEFAULT '',
    device     TEXT    NOT NULL DEFAULT '',
    watched_at INTEGER NOT NULL DEFAULT 0 CHECK (watched_at >= 0),
    PRIMARY KEY (platform, room_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_history_watched ON history(watched_at DESC);
"#;

pub(crate) fn lock() -> MutexGuard<'static, ()> {
    match STORE_LOCK.lock() {
        Ok(guard) => guard,
        Err(poison) => poison.into_inner(),
    }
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

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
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

pub(crate) fn open_db() -> Result<Connection, String> {
    let path = db_path().ok_or_else(|| "当前平台没有数据存储目录".to_string())?;
    let legacy = legacy_path_for(&path);
    open_connection(&path, Some(&legacy))
}

pub(crate) fn prepare_connection(
    conn: &mut Connection,
    legacy_json: Option<&Path>,
) -> Result<(), String> {
    conn.busy_timeout(Duration::from_millis(5000))
        .map_err(|error| format!("设置数据库超时失败：{error}"))?;
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
        .map_err(|error| format!("初始化数据库失败：{error}"))?;
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|error| format!("读取数据库版本失败：{error}"))?;
    if version < SCHEMA_VERSION {
        init_schema(conn, legacy_json, version)?;
    }
    Ok(())
}

fn init_schema(
    conn: &mut Connection,
    legacy_json: Option<&Path>,
    from_version: i64,
) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("初始化数据库失败：{error}"))?;
    tx.execute_batch(SCHEMA_SQL)
        .map_err(|error| format!("创建数据表失败：{error}"))?;
    // 旧库的 rooms 没有分区列；新库由 SCHEMA_SQL 建出，无需重复添加。
    if !has_column(&tx, "rooms", "area").map_err(|error| format!("读取表结构失败：{error}"))? {
        tx.execute_batch("ALTER TABLE rooms ADD COLUMN area TEXT NOT NULL DEFAULT '';")
            .map_err(|error| format!("添加分区列失败：{error}"))?;
    }
    // 旧 stats.json 只在首次建库时迁入；后续升版本补表不重复导入。
    if from_version == 0 {
        crate::stats::import_legacy(&tx, legacy_json)?;
    }
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)
        .map_err(|error| format!("写入数据库版本失败：{error}"))?;
    tx.commit()
        .map_err(|error| format!("初始化数据库失败：{error}"))
}

fn has_column(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(1)? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 清除本机信息：删除数据库文件、WAL/SHM 与迁移前的旧 `stats.json`。
pub(crate) fn clear_all() -> Result<(), String> {
    let _guard = lock();
    let Some(db) = db_path() else {
        return Ok(());
    };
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
    fn 旧版本数据库升级时补建观看记录表并保留统计() {
        let dir = temp_dir("upgrade");
        let db_path = dir.join("stats.db");
        {
            let conn = Connection::open(&db_path).expect("建旧库");
            conn.execute_batch(
                "CREATE TABLE rooms (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL,
                     user_name TEXT NOT NULL DEFAULT '', cover TEXT NOT NULL DEFAULT '',
                     total_ms INTEGER NOT NULL DEFAULT 0, visits INTEGER NOT NULL DEFAULT 0,
                     last_at INTEGER NOT NULL DEFAULT 0,
                     PRIMARY KEY (platform, room_id)
                 ) WITHOUT ROWID;
                 CREATE TABLE daily (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL, day TEXT NOT NULL,
                     device TEXT NOT NULL DEFAULT '', ms INTEGER NOT NULL DEFAULT 0,
                     visits INTEGER NOT NULL DEFAULT 0,
                     PRIMARY KEY (platform, room_id, day, device)
                 ) WITHOUT ROWID;
                 PRAGMA user_version = 1;",
            )
            .expect("建 v1 表");
            conn.execute(
                "INSERT INTO rooms VALUES ('bilibili', '1', '旧主播', '', 1000, 1, 10)",
                [],
            )
            .expect("写旧统计");
        }
        let conn = open_connection(&db_path, None).expect("升级打开");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("版本");
        assert_eq!(version, SCHEMA_VERSION);
        for table in ["rooms", "daily", "history", "hourly", "sessions"] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .expect("表存在");
            assert_eq!(exists, 1, "{table} 表存在");
        }
        assert!(has_column(&conn, "rooms", "area").expect("读取列"));
        let rooms: i64 = conn
            .query_row("SELECT COUNT(*) FROM rooms", [], |row| row.get(0))
            .expect("统计保留");
        assert_eq!(rooms, 1);
        drop(conn);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn v2升级补房间分区与小时会话表() {
        let dir = temp_dir("upgrade-v2");
        let db_path = dir.join("stats.db");
        {
            let conn = Connection::open(&db_path).expect("建 v2 库");
            conn.execute_batch(
                "CREATE TABLE rooms (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL,
                     user_name TEXT NOT NULL DEFAULT '', cover TEXT NOT NULL DEFAULT '',
                     total_ms INTEGER NOT NULL DEFAULT 0, visits INTEGER NOT NULL DEFAULT 0,
                     last_at INTEGER NOT NULL DEFAULT 0,
                     PRIMARY KEY (platform, room_id)
                 ) WITHOUT ROWID;
                 CREATE TABLE daily (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL, day TEXT NOT NULL,
                     device TEXT NOT NULL DEFAULT '', ms INTEGER NOT NULL DEFAULT 0,
                     visits INTEGER NOT NULL DEFAULT 0,
                     PRIMARY KEY (platform, room_id, day, device)
                 ) WITHOUT ROWID;
                 CREATE TABLE history (
                     platform TEXT NOT NULL, room_id TEXT NOT NULL,
                     title TEXT NOT NULL DEFAULT '', user_name TEXT NOT NULL DEFAULT '',
                     cover TEXT NOT NULL DEFAULT '', online INTEGER NOT NULL DEFAULT 0,
                     area TEXT NOT NULL DEFAULT '', device TEXT NOT NULL DEFAULT '',
                     watched_at INTEGER NOT NULL DEFAULT 0,
                     PRIMARY KEY (platform, room_id)
                 ) WITHOUT ROWID;
                 PRAGMA user_version = 2;",
            )
            .expect("建 v2 表");
        }
        let conn = open_connection(&db_path, None).expect("升级打开");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("版本");
        assert_eq!(version, SCHEMA_VERSION);
        assert!(has_column(&conn, "rooms", "area").expect("读取列"));
        for table in ["hourly", "sessions"] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .expect("表存在");
            assert_eq!(exists, 1, "{table} 表存在");
        }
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
