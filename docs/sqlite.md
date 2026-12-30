# 本机 SQLite 存储（统计与观看记录）

> 代码：`src-tauri/src/db.rs`（连接、表结构、版本迁移、整库清空）、`src-tauri/src/stats.rs`（观看统计）、
> `src-tauri/src/report.rs`（年度 / 月度报告聚合）、`src-tauri/src/history.rs`（观看记录）。数据库文件
> `stats.db`（Windows `<data_root>/stats.db`，安卓应用 files 目录，其他平台 `temp/starveil/stats.db`）。

观看统计与观看记录同库存于 `stats.db`，统计占 `rooms` / `daily` / `hourly` / `sessions` 四张表，观看记录占
`history` 表，写入、清空与同步语义互不影响。统计与观看记录都不裁剪、不设条数上限：统计保留全部日期、房间、
小时与会话，观看记录保留每个房间最近一次进房。年度 / 月度报告由 `report_load` 实时聚合，不落库。

## 文件与连接

- SQLite 3 由 `rusqlite` 的 `bundled` 特性静态编入，不依赖系统库。
- 每个操作打开一次连接，`busy_timeout = 5s`；连接初始化执行
  `PRAGMA foreign_keys = ON`、`PRAGMA journal_mode = WAL`、`PRAGMA synchronous = NORMAL`。
- 进程内所有数据库读写由 `db::lock()` 串行保护；单次写入或同步合并使用 SQLite 事务。
- 结构版本写在 `PRAGMA user_version`，当前为 `3`。`prepare_connection` 在版本低于当前值时建表并迁移，
  已有表用 `CREATE TABLE IF NOT EXISTS` 补齐，旧库缺的列用 `ALTER TABLE` 补上。

## 表结构

### `rooms`

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `platform` | TEXT | NOT NULL | 平台 id，如 `bilibili`、`douyin` |
| `room_id` | TEXT | NOT NULL | 房间号 |
| `user_name` | TEXT | NOT NULL DEFAULT '' | 主播昵称，最近一次非空值覆盖 |
| `cover` | TEXT | NOT NULL DEFAULT '' | 主播封面，最近一次非空值覆盖 |
| `area` | TEXT | NOT NULL DEFAULT '' | 分区名称，最近一次非空值覆盖 |
| `total_ms` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 累计观看时长（毫秒），兼容旧结构 |
| `visits` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 累计进房次数，兼容旧结构 |
| `last_at` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 最近一次进房或观看时长写入的毫秒时间戳 |

- 主键 `(platform, room_id)`，`WITHOUT ROWID`。一行即一个主播房间，按主键点查。
- `total_ms` / `visits` 对应旧 `stats.json` 的累计字段：本机写入时自增，同步合并取较大值。旧版 400 天裁剪只删
  日明细、保留累计值，迁移后这些历史累计仍在。**统计页与报告以 `daily` 聚合为准，不读这两列。**
- `user_name` / `cover` / `area` 只做展示，进房带非空值才覆盖，避免空值冲掉已有信息。

### `hourly`

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `platform` | TEXT | NOT NULL | 平台 id |
| `room_id` | TEXT | NOT NULL | 房间号 |
| `day` | TEXT | NOT NULL，格式 CHECK | 本地时区自然日 `YYYY-MM-DD` |
| `hour` | INTEGER | NOT NULL，CHECK 0..23 | 本地时区小时 |
| `device` | TEXT | NOT NULL DEFAULT '' | 设备 id |
| `ms` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 该小时累计观看时长（毫秒） |
| `visits` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 该小时进房次数 |

- 主键 `(platform, room_id, day, hour, device)`，`WITHOUT ROWID`；外键 `(platform, room_id)` 指向 `rooms`
  `ON DELETE CASCADE`。
- 索引 `idx_hourly_day(day, hour)`：报告按区间汇总小时分布。
- 只从 v3 起写入，旧数据的日汇总不回填到小时。

### `sessions`

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | INTEGER | PRIMARY KEY AUTOINCREMENT | 会话 id |
| `platform` | TEXT | NOT NULL | 平台 id |
| `room_id` | TEXT | NOT NULL | 房间号 |
| `device` | TEXT | NOT NULL DEFAULT '' | 设备 id |
| `started_at` | INTEGER | NOT NULL | 进房毫秒时间戳 |
| `ms` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 本次会话累计观看时长（毫秒） |

- 每次进房 `INSERT` 一条新会话，观看时长累加到同一 `(platform, room_id, device)` 最近一次会话（按
  `started_at DESC, id DESC` 取一条）。
- 索引 `idx_sessions_started(started_at)`（按区间统计会话数、平均与最长单次观看）、
  `idx_sessions_room(platform, room_id, device, started_at DESC)`（写入时定位最近一次会话）。
- 只从 v3 起写入，旧数据的日汇总不回填为会话。

### `daily`

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `platform` | TEXT | NOT NULL | 平台 id |
| `room_id` | TEXT | NOT NULL | 房间号 |
| `day` | TEXT | NOT NULL，格式 CHECK | 本地时区自然日 `YYYY-MM-DD` |
| `device` | TEXT | NOT NULL DEFAULT '' | 设备 id；空串保留旧数据中无设备归属的日汇总 |
| `ms` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 当日累计观看时长（毫秒） |
| `visits` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 当日进房次数 |

- 主键 `(platform, room_id, day, device)`，`WITHOUT ROWID`。
- 外键 `(platform, room_id)` 指向 `rooms`，`ON DELETE CASCADE`。
- `day` 约束：`day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`。
- 索引：
  - `idx_daily_day(day)`：全局时间范围聚合、月度 / 年度报告。
  - `idx_daily_device_day(device, day)`：按设备筛选与本机关注指数。
- 不存当日合计列与月度汇总表：当日 / 当月 / 当年合计都从 `daily` 聚合，避免与明细不同步；数据到百万行级别
  再在升版本时加预聚合汇总表。

### `history`

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `platform` | TEXT | NOT NULL | 平台 id |
| `room_id` | TEXT | NOT NULL | 房间号 |
| `title` | TEXT | NOT NULL DEFAULT '' | 进房时的直播间标题 |
| `user_name` | TEXT | NOT NULL DEFAULT '' | 主播昵称 |
| `cover` | TEXT | NOT NULL DEFAULT '' | 封面地址（前端已规范化为 canonical 地址） |
| `online` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 进房时的在线人数 |
| `area` | TEXT | NOT NULL DEFAULT '' | 分区名称 |
| `device` | TEXT | NOT NULL DEFAULT '' | 最近一次观看的设备 id |
| `watched_at` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 最近一次进房的毫秒时间戳 |

- 主键 `(platform, room_id)`，`WITHOUT ROWID`：一个房间只保留一条，重进时覆盖为最新信息并刷新 `watched_at`。
- 索引 `idx_history_watched(watched_at DESC)`：按时间倒序读取（同时间戳再按平台、房间号排序）。
- 不设条数上限，不裁剪；`clear` 是观看记录唯一的删除入口。
- 不复制统计的 `total_ms/visits/daily`，也不存设备名；设备名仍由前端 `simple-live.devices.v1` 维护，随同步包
  `devices` 段交换。
- 与 `buildBundle()` / 同步包 v3 的 `h` 表、本机备份的 `history` 数组字段一一对应，字段名仍是蛇形
  （`room_id`、`user_name`、`watched_at`）。

## 设计要点

- **统计粒度**：房间 × 本地自然日 × 设备。同一天多设备从不同终端合并时，同一格天然取较大值，不重复叠加。
- **`day` 用本地日期文本**：与前端 `dayKey()`、屏蔽日期写法一致；字典序即日期顺序，范围查询用 `day >= ?`，
  月份 / 年份用 `substr(day, 1, 7)` / `substr(day, 1, 4)`。不存 UTC 时间戳，避免跨时区把凌晨算到前一天。
- **统计拆多张表**：进房与播放心跳每 30 秒写一次 `daily`、`hourly` 并更新 `rooms` 与 `sessions`；主播改名 /
  换封面 / 换分区只更新 `rooms` 一行；明细独立成行，查询与写入都不需要解整份 JSON。
- **小时与会话明细从 v3 起写**：`hourly` 支撑时段分布，`sessions` 支撑单次观看统计；日期时间按本地时区拆出
  `day` / `hour`，会话 `started_at` 存毫秒时间戳。`hourly` 与 `sessions` 不参与同步包与本机备份。
- **观看记录独立一张表**：只在进房时写一次，按房间去重并维护最近时间；观看记录页、备份、同步包都从这张表
  对应的内存列表取数，与统计的按天明细互不耦合。
- **不裁剪**：统计与观看记录都没有天数、房间数、文件大小或条数上限。

## 写入与同步合并

### 观看统计

- **进房** `bump_visit`：一个事务内 upsert `rooms`（`visits + 1`、`last_at` 取大、昵称 / 封面 / 分区非空才
  覆盖）、upsert `daily` 与 `hourly`（`visits + 1`），并 `INSERT` 一条 `sessions` 新会话。
- **观看时长** `add_watch_time`：不足 1000 毫秒忽略；`UPDATE rooms` 只作用于已存在的房间（未进过房不凭空建
  条目），同一事务内 upsert `daily` 与 `hourly` 的 `ms`，并把时长累加到该 `(platform, room_id, device)` 最近一次
  会话。
- **导入 / 同步** `merge_stats` / `merge_incoming` / `merge_back`：入参仍是旧 JSON 结构 `{v, rooms: {...}}`。
  - 房间：昵称 / 封面 / 分区非空覆盖；`total_ms`、`visits`、`last_at` 分别取较大值。
  - 日明细：同 `(platform, room_id, day, device)` 的 `ms`、`visits` 分别取较大值（SQL `MAX` upsert）。
  - `replace = true` 先删 `sessions`、`hourly`、`daily`、`rooms` 全部行再写入；整次合并一个 `IMMEDIATE`
    事务。
  - 非法日期、空设备 id、空平台 / 房间号跳过，与旧逻辑一致。
- **导出** `load_snapshot`：从 `rooms` + `daily` 重建 `Stats`（`v = 2`；`daily[day].ms` / `visits` 为当天各设备
  求和）。同步包 v3 的 `t` 表、本机备份 `stats` 段与局域网互同步继续用这个 JSON 结构。

### 观看记录

- **进房** `history_record`：按 `(platform, room_id)` upsert，新时间戳（含相等）覆盖全部字段并刷新
  `watched_at`；`watched_at` 更早的迟到写入直接忽略（SQL `WHERE excluded.watched_at >= history.watched_at`）。
  前端 `recordHistory()` 同时更新内存里的 `state.history`，写库失败不回滚界面。
- **读取** `history_load`：按 `watched_at DESC, platform ASC, room_id ASC` 返回全部记录，字段保持蛇形。
- **导入 / 同步** `history_merge(incoming, replace)`：`incoming` 为条目数组，兼容驼峰与蛇形字段
  （`roomId/room_id`、`userName/user_name`、`face/cover`、`updatedAt/watched_at`）。
  - 同一房间保留 `watched_at` 较新的一条，平手保留本机；较旧的一条只补空字段（`title`、`user_name`、`cover`、
    `area`、`device`；`online` 非零才覆盖），`watched_at` 取较大值。
  - `title` 为空时用 `user_name` 兜底（与旧导入逻辑一致）。
  - `replace = true` 先 `DELETE FROM history` 再写入（空数组也能清空）；整次合并一个 `IMMEDIATE` 事务。
  - 跳过非对象、空平台或空房间号的条目；平台白名单过滤与未知平台计数仍在前端 `unpack.js` 完成。
- **清空统计** `stats_clear`：只 `DELETE FROM sessions`、`DELETE FROM hourly`、`DELETE FROM daily`、
  `DELETE FROM rooms`，保留 `history` 表；同时删除迁移后保留的旧 `stats.json`。
- **清空观看记录** `history_clear`：只 `DELETE FROM history`，保留统计表；库文件不存在时直接返回。
- **清除本机信息** `db::clear_all`：删除 `stats.db`、`-wal`、`-shm`、`-journal` 与旧 `stats.json`。

## 查询

- `stats_view(range, device_ids, local_id)`：`week / month / year / all` 转成与前端一致的本地零点日
  （`week` 从周一算），SQL 过滤 `day >= 起始日` 并聚合房间；`active_days` 为范围内有非零记录的日期数；
  设备清单按总时长降序、并列时本机在前，本机即使无数据也保留；`device_ids` 只保留仍存在的设备。
- `follow_activity(days, local_id)`：只查 `device = 本机` 且 `day >= cutoff_day`（cutoff 当天整天计入），
  按房间输出 `score = ln(1 + visits + ms / 600000)`、`minutes = round(ms / 60000)`。
- `report_periods()`：`SELECT substr(day, 1, 7) ... WHERE ms > 0 OR visits > 0 GROUP BY month`，返回有数据的
  月份倒序（`YYYY-MM`）与由月份前四位得到的年份倒序（`YYYY`）。是否已到推出时间由前端判断。
- `report_load(period)`：`period` 为 `YYYY`（1 月 1 日至 12 月 31 日）或 `YYYY-MM`（当月），非法格式报错；
  报告不落库，一次实时聚合并返回完整结构。
  - 总览：区间内 `ms > 0 OR visits > 0` 的 `daily` 求和；`active_days` 为有效天数，`room_count` 为去重房间数，
    `avg_daily_ms = total_ms / active_days`；`elapsed_days` 为区间起点到 `min(区间终点, 今天)` 的自然日数；
    `prev_*` 为上一整年或上一自然月的同口径合计。
  - `platforms` 按 `daily` 平台分组；`top_rooms` 按房间聚合取前 10，join `rooms` 带昵称 / 封面 / 分区；
    `days` 按日分组；`weekdays` 周一为 0（`(strftime('%w', day) + 6) % 7`）。
  - `hours` / `hour_visits`：从 `hourly` 按小时汇总区间内数据；无数据时全 0。
  - `areas`：`rooms.area` 非空的房间按分区汇总取前 8；`devices` 按设备的 `daily` 汇总。
  - `companion`：区间内有观看的房间中历史首次观看日（全库 `MIN(day)`）最早的一个；`new_rooms` /
    `new_room_count`：历史首次观看日落在区间内的房间（前 5 条与总数）。
  - `longest_streak` 及起止日：有效观看日升序的最长连续天数。
  - `session_count` / `session_avg_ms` / `session_longest`：`sessions` 中 `started_at` 落在区间内且 `ms > 0`
    的会话条数、合计时长除以条数、时长最长的一条（带平台、房间与昵称）。
- 观看记录页取 `history_load` 全量到前端内存 `state.history`（按时间倒序），列表按 120 条分批渲染；需要按
  日期或平台筛选时直接查 `history` 表即可（`idx_history_watched` 满足时间排序）。

## 迁移

### `stats.json` → `rooms` / `daily`

首次打开且 `user_version = 0` 时，在一个 `IMMEDIATE` 事务内建表并读取同目录的 `stats.json`：

- 文件不存在或 JSON 解析失败：跳过导入，建空库并写当前结构版本；旧文件原样保留。
- 成功：导入 `rooms` 全部字段与 `daily` 全部有效日期、设备；非法日期丢弃；`daily` 缺 `dev` 但有汇总数的日期
  以 `device = ''` 保留。
- 旧 `stats.json` 原样保留作备份；是否已迁移只看 `user_version`，不会重复导入。
- 旧数据中 `total_ms / visits` 可能大于 `SUM(daily)`（旧版 400 天裁剪只删日明细、保留累计值），迁移时原样保留。

### `localStorage` 观看记录 → `history`

前端 `initHistory()` 在应用启动、渲染页面前执行：

- 读取旧键 `simple-live.history.v2`（`data/store/history.js`），逐条规范化为 snake_case 后调用
  `history_merge(entries, false)` 合并进数据库，成功后删除旧键；失败保留旧键，下次启动重试。
- 迁移是幂等的：重复导入同一批记录只会按 `watched_at` 合并，不产生重复行。
- 浏览器演示模式（无 Tauri 后端）继续用该 localStorage 键保存观看记录。

### 结构版本

- `1`：`rooms`、`daily` 两张统计表。
- `2`：新增 `history` 表及 `idx_history_watched` 索引。升级时只补表，不重复导入 `stats.json`。
- `3`：`rooms` 补 `area` 列；新增 `hourly`、`sessions` 表及各自索引。旧库在 `init_schema` 里用
  `PRAGMA table_info` 判断是否补列；只建新表，不把旧日汇总回填为小时或会话。

## 同步包与局域网

- 同步包 v3 的 `t`（统计）与 `h`（观看记录）表与局域网 `POST /sync/stats` 协议不变，仍是 JSON；数据库只承担
  本机存储。
- 观看记录取消 2000 条上限后随使用时长增长，同步包仍整体 gzip；局域网单次请求有 16 MB 上限，历史很长时可
  后续增加增量同步或按年导出，不改变表结构。

## 报告查询示例

```sql
-- 月度汇总（全部房间 / 全部设备）
SELECT substr(day, 1, 7) AS month, SUM(ms) AS ms, SUM(visits) AS visits
FROM daily
WHERE day >= '2026-01-01' AND day < '2027-01-01'
GROUP BY month
ORDER BY month;

-- 年度按平台排行
SELECT r.platform, SUM(d.ms) AS ms, SUM(d.visits) AS visits
FROM daily d
JOIN rooms r ON r.platform = d.platform AND r.room_id = d.room_id
WHERE d.day >= '2026-01-01' AND d.day < '2027-01-01'
GROUP BY r.platform
ORDER BY ms DESC;

-- 某月主播排行（可按设备筛选）
SELECT r.platform, r.room_id, r.user_name, SUM(d.ms) AS ms, SUM(d.visits) AS visits
FROM daily d
JOIN rooms r ON r.platform = d.platform AND r.room_id = d.room_id
WHERE d.day >= '2026-12-01' AND d.day < '2027-01-01'
  AND d.device IN ('dev-a')
GROUP BY r.platform, r.room_id
ORDER BY ms DESC
LIMIT 50;

-- 观看记录按日期统计进房过的不同房间数
SELECT day, COUNT(*) FROM (
  SELECT platform, room_id, date(watched_at / 1000, 'unixepoch', 'localtime') AS day
  FROM history
)
GROUP BY day
ORDER BY day DESC;
```

> 注：`watched_at` 存毫秒时间戳，示例用 SQLite 的 `localtime` 换算本地日期；Rust / 前端里的日期键仍用
> 现有 `day_key()` / `dayKey()`，与 `daily.day` 保持同一时区口径。
