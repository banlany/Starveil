# 本机 SQLite 存储（统计与观看记录）

> 代码：`src-tauri/src/db.rs`（连接复用、表结构、旧 `stats.json` 导入、整库清空）、`src-tauri/src/stats.rs`（观看统计）、
> `src-tauri/src/report.rs`（年度 / 月度报告聚合）、`src-tauri/src/history.rs`（观看记录）。数据库文件
> `stats.db`（Windows `<data_root>/stats.db`，安卓应用 files 目录，其他平台 `temp/starveil/stats.db`）。

观看统计与观看记录同库存于 `stats.db`，统计占 `rooms` / `daily` / `hourly` / `sessions` / `areas` /
`area_daily` 六张表，观看记录占 `history` 表，写入、清空与同步语义互不影响。`rooms` / `history` 均保存主播
头像地址，供记录、统计排行与报告优先显示头像。统计与观看记录都不自动裁剪、不设条数上限：统计保留全部日期、房间、
小时、会话与分区，观看记录保留每个房间最近一次进房；用户可在「设置 → 数据管理」按截止日期手动清理旧数据。年度 / 月度报告由 `report_load` 实时聚合，不落库；结果缓存在进程内，统计写入、合并或清空后失效。

## 文件与连接

- SQLite 3 由 `rusqlite` 的 `bundled` 特性静态编入，不依赖系统库；启用 `cache` 特性复用预编译语句。
- 进程内复用一条连接，所有读写经 `db::with_db()` 串行访问；首次打开时设 `busy_timeout = 5s`、
  `PRAGMA foreign_keys = ON`、`PRAGMA journal_mode = WAL`、`PRAGMA synchronous = NORMAL`，
  并设 `set_prepared_statement_cache_capacity(32)`，常用写入用 `prepare_cached`。
- 结构版本写在 `PRAGMA user_version`，当前为 `2`。`prepare_connection` 按版本分流：`0` 建表并导入旧
  `stats.json` 后按现有分区回填分区表；`1` 升级到 v2（补头像列、建分区表、重建带 `area` 且改自然主键的
  `sessions`、回填分区）；其他版本报错并提示升级应用。

## 表结构

### `rooms`

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `platform` | TEXT | NOT NULL | 平台 id，如 `bilibili`、`douyin` |
| `room_id` | TEXT | NOT NULL | 房间号 |
| `user_name` | TEXT | NOT NULL DEFAULT '' | 主播昵称，最近一次非空值覆盖 |
| `avatar` | TEXT | NOT NULL DEFAULT '' | 主播头像地址，最近一次非空值覆盖 |
| `cover` | TEXT | NOT NULL DEFAULT '' | 主播封面，最近一次非空值覆盖 |
| `area` | TEXT | NOT NULL DEFAULT '' | 分区名称，最近一次非空值覆盖 |
| `total_ms` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 累计观看时长（毫秒），来自旧 `stats.json` |
| `visits` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 累计进房次数，来自旧 `stats.json` |
| `last_at` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 最近一次进房或观看时长写入的毫秒时间戳 |

- 主键 `(platform, room_id)`，`WITHOUT ROWID`。一行即一个主播房间，按主键点查。
- `total_ms` / `visits` 对应旧 `stats.json` 的累计字段：本机写入时自增，同步合并取较大值。
  **统计页与报告以 `daily` 聚合为准，不读这两列。**
- `user_name` / `avatar` / `cover` / `area` 只做展示：本机进房带非空值才覆盖；同步合并时非空优先，两边都非空按 `last_at` 新者优先、相同取字典序较大值。

### `areas`

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `platform` | TEXT | NOT NULL | 平台 id |
| `area` | TEXT | NOT NULL | 分区名称 |
| `total_ms` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 累计观看时长（毫秒），写入自增、合并取大 |
| `visits` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 累计进房次数，写入自增、合并取大 |
| `last_at` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 最近一次进房或观看时长写入的毫秒时间戳 |

- 主键 `(platform, area)`，`WITHOUT ROWID`。分区排行与合计以 `area_daily` 为准，这两列只保存累计值与最近时间。
- 分区名称来自进房时传入的 `area` 或 `rooms.area`，同一主播换分区后分别计入各自分区。

### `area_daily`

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `platform` | TEXT | NOT NULL | 平台 id |
| `area` | TEXT | NOT NULL | 分区名称 |
| `day` | TEXT | NOT NULL，格式 CHECK | 本地时区自然日 `YYYY-MM-DD` |
| `device` | TEXT | NOT NULL DEFAULT '' | 设备 id |
| `ms` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 当日该分区累计观看时长（毫秒） |
| `visits` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 当日该分区进房次数 |

- 主键 `(platform, area, day, device)`，`WITHOUT ROWID`；外键 `(platform, area)` 指向 `areas`
  `ON DELETE CASCADE`。
- 索引 `idx_area_daily_day(day)`（报告按区间汇总分区排行）、`idx_area_daily_device_day(device, day)`。
- 每次写入按会话所属分区累加；合并时同格取较大值。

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
- 旧 `stats.json` 无小时明细，不回填。

### `sessions`

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `platform` | TEXT | NOT NULL | 平台 id |
| `room_id` | TEXT | NOT NULL | 房间号 |
| `device` | TEXT | NOT NULL DEFAULT '' | 设备 id |
| `started_at` | INTEGER | NOT NULL CHECK >= 0 | 进房毫秒时间戳 |
| `ms` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 本次会话累计观看时长（毫秒） |
| `area` | TEXT | NOT NULL DEFAULT '' | 进房时的分区名称，观看时长按它归入 `area_daily` |

- 主键 `(platform, room_id, device, started_at)`，`WITHOUT ROWID`：同一设备同一毫秒重复进房只留一条
  （`INSERT ... ON CONFLICT` 更新 `area`），跨设备合并时按自然主键幂等收敛。
- 外键 `(platform, room_id)` 指向 `rooms` `ON DELETE CASCADE`。
- 每次进房 `INSERT` 一条新会话，观看时长累加到同一 `(platform, room_id, device)` 最近一次会话（按
  `started_at DESC` 取一条）。
- 索引 `idx_sessions_started(started_at)`（按区间统计会话数、平均与最长单次观看）、
  `idx_sessions_room(platform, room_id, device, started_at DESC)`（写入时定位最近一次会话）。
- 旧 `stats.json` 无会话明细，不回填。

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
| `avatar` | TEXT | NOT NULL DEFAULT '' | 主播头像地址（前端已规范化为 canonical 地址）；旧 v1 记录为空，界面回退封面 |
| `cover` | TEXT | NOT NULL DEFAULT '' | 封面地址（前端已规范化为 canonical 地址） |
| `online` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 进房时的在线人数 |
| `area` | TEXT | NOT NULL DEFAULT '' | 分区名称 |
| `device` | TEXT | NOT NULL DEFAULT '' | 最近一次观看的设备 id |
| `watched_at` | INTEGER | NOT NULL DEFAULT 0 CHECK >= 0 | 最近一次进房的毫秒时间戳 |

- 主键 `(platform, room_id)`，`WITHOUT ROWID`：一个房间只保留一条，重进时覆盖为最新信息并刷新 `watched_at`。
- 索引 `idx_history_watched(watched_at DESC)`：按时间倒序读取（同时间戳再按平台、房间号排序）。
- 不设条数上限，不自动裁剪；`clear` 与按日期清理 `cleanup_old_data` 是观看记录的删除入口。
- 不复制统计的 `total_ms/visits/daily`，也不存设备名；设备名仍由前端 `starveil.devices.v1` 维护，随同步包
  `devices` 段交换。
- 与 `buildBundle()` / 同步包 v3 的 `h` 表、本机备份的 `history` 数组字段一一对应，字段名仍是蛇形
  （`room_id`、`user_name`、`watched_at`）。

## 设计要点

- **统计粒度**：房间 × 本地自然日 × 设备；分区另有 `area × 本地自然日 × 设备`。同一天多设备从不同终端
  合并时，同一格天然取较大值，不重复叠加。
- **`day` 用本地日期文本**：与前端 `dayKey()`、屏蔽日期写法一致；字典序即日期顺序，范围查询用 `day >= ?`，
  月份 / 年份用 `substr(day, 1, 7)` / `substr(day, 1, 4)`。不存 UTC 时间戳，避免跨时区把凌晨算到前一天。
- **统计拆多张表**：进房与播放心跳每 30 秒写一次 `daily`、`hourly` 并更新 `rooms` 与 `sessions`；主播改名 /
  换封面 / 换分区只更新 `rooms` 一行；明细独立成行，查询与写入都不需要解整份 JSON。
- **小时、会话与分区明细**：`hourly` 支撑时段分布，`sessions` 支撑单次观看统计，`area_daily` 支撑分区排行
  与月度 / 年度报告的分区归属；日期时间按本地时区拆出 `day` / `hour`，会话 `started_at` 存毫秒时间戳。
  这三张明细与 `areas` 都参与同步包、本机备份与局域网互同步，保证多设备看到的统计与报告一致。
- **分区按会话归属**：同一主播换了分区后，旧会话的时长仍记在旧分区，新会话与新观看时长记在新分区；
  `rooms.area` 仍只保留最近一次非空值。
- **观看记录独立一张表**：只在进房时写一次，按房间去重并维护最近时间；观看记录页、备份、同步包都从这张表
  对应的内存列表取数，与统计的按天明细互不耦合。
- **不自动裁剪**：统计与观看记录都没有天数、房间数、文件大小或条数上限；只有用户主动清理。

## 写入与同步合并

### 观看统计

- **进房** `bump_visit`：一个事务内 upsert `rooms`（`visits + 1`、`last_at` 取大、昵称 / 头像 / 封面 / 分区
  非空才覆盖）、upsert `daily` 与 `hourly`（`visits + 1`），`INSERT` 一条带 `area` 的 `sessions` 新会话
  （同设备同毫秒冲突时更新分区）；生效分区非空时同步 upsert `areas` 与 `area_daily` 的 `visits`。
- **观看时长** `add_watch_time`：不足 1000 毫秒忽略；`UPDATE rooms` 只作用于已存在的房间（未进过房不凭空建
  条目），同一事务内 upsert `daily` 与 `hourly` 的 `ms`，把时长累加到该 `(platform, room_id, device)` 最近一次
  会话，并按该会话的 `area`（为空时回退 `rooms.area`）累加 `areas` 与 `area_daily` 的 `ms`。
- **导入 / 同步** `merge_stats` / `merge_incoming` / `merge_back`：口径统一的规范对象
  `{v, rooms, areas, hourly, sessions}`，缺某段时不动本机对应表。
  - 房间：`total_ms`、`visits`、`last_at` 分别取较大值；昵称 / 头像 / 封面 / 分区非空优先，两边都非空时
    `last_at` 较新的一侧胜出，`last_at` 相同取字典序较大值。规则对称且幂等，两端互相同步后资料一致。
  - 日明细：房间与分区的 `daily` 均按 `(platform, scope, day, device)` 对 `ms`、`visits` 取较大值。
  - 分区：`total_ms`、`visits`、`last_at` 分别取较大值。
  - 小时：同 `(platform, room_id, day, hour, device)` 的 `ms`、`visits` 取较大值；`hour` 越界、日期非法或
    设备为空的条目跳过。
  - 会话：按自然主键 `(platform, room_id, device, started_at)` upsert，`ms` 取较大值；`area` 非空优先，
    两边都非空取字典序较大值。
  - `replace = true` 先删 `sessions`、`hourly`、`daily`、`rooms`、`area_daily`、`areas` 全部行再写入；
    整次合并一个 `IMMEDIATE` 事务。
  - 非法日期、空设备 id、空平台 / 房间号跳过。
- **导出** `load_snapshot`：从六张表重建 `Stats`（`v = 3`；`daily[day].ms` / `visits` 为当天各设备求和）。
  同步包 v3 的 `t` / `ar` / `ho` / `se` 表、本机备份 `stats` 段与局域网互同步继续用这个 JSON 结构。

### 观看记录

- **进房** `history_record`：按 `(platform, room_id)` upsert，新时间戳（含相等）覆盖全部字段并刷新
  `watched_at`；`watched_at` 更早的迟到写入直接忽略（SQL `WHERE excluded.watched_at >= history.watched_at`）。
  前端 `recordHistory()` 同时更新内存里的 `state.history`，写库失败不回滚界面。
- **读取** `history_load`：按 `watched_at DESC, platform ASC, room_id ASC` 返回全部记录，字段保持蛇形。
- **导入 / 同步** `history_merge(incoming, replace)`：`incoming` 为条目数组，兼容驼峰与蛇形字段
  （`roomId/room_id`、`userName/user_name`、`face/cover`、`updatedAt/watched_at`）。
  - 同一房间保留 `watched_at` 较新的一条；`watched_at` 相同按 `(title, user_name, avatar, cover, area, device, online)` 比较取较大的一条，保证两端合并结果一致；较旧的一条只补空字段（`title`、`user_name`、`avatar`、
    `cover`、`area`、`device`；`online` 非零才覆盖），`watched_at` 取较大值。
  - `title` 为空时用 `user_name` 兜底（与旧导入逻辑一致）。
  - `replace = true` 先 `DELETE FROM history` 再写入（空数组也能清空）；整次合并一个 `IMMEDIATE` 事务。
  - 跳过非对象、空平台或空房间号的条目；平台白名单过滤与未知平台计数仍在前端 `unpack.js` 完成。
- **清空统计** `stats_clear`：只删除 `sessions`、`hourly`、`daily`、`rooms`、`area_daily`、`areas` 各表全部
  行，保留 `history` 表；提交后执行 `VACUUM` 与 `PRAGMA wal_checkpoint(TRUNCATE)` 回收数据文件与 WAL 空间，
  并令报告缓存失效；同时删除迁移后保留的旧 `stats.json`。
- **清空观看记录** `history_clear`：只 `DELETE FROM history`，保留统计表；库文件不存在时直接返回。
- **清除本机信息** `db::clear_all`：删除 `stats.db`、`-wal`、`-shm`、`-journal` 与旧 `stats.json`。
- **占用查询** `data_usage`：返回 `stats.db` 与 `-wal` 的文件大小、`history` 条数，以及 `daily` / `hourly` /
  `area_daily` 中最早与最晚的 `day`。
- **按日期清理** `cleanup_old_data(cutoff_day, dry_run)`：`cutoff_day` 为本地日期 `YYYY-MM-DD`，不能晚于今天。
  - 删除 `watched_at < 截止日零时` 的 `history`、`started_at < 截止日零时` 的 `sessions`、`day < cutoff_day` 的
    `daily` / `hourly` / `area_daily`。
  - `areas` 按剩余 `area_daily` 重建 `total_ms` / `visits`，`last_at` 取剩余 `sessions` 中该分区最大的
    `started_at`（无会话时取最后一天本地日末）；没有剩余明细的分区删除（`area_daily` 级联清理）。
  - `rooms` 按剩余 `daily` 重建 `total_ms` / `visits`，`last_at` 取该房间剩余 `sessions` 最大 `started_at`
    （无会话时取最后一天本地日末）；没有剩余明细的房间删除。
  - 提交后执行 `VACUUM` 与 `PRAGMA wal_checkpoint(TRUNCATE)` 并令报告缓存失效。`dry_run = true` 时只统计
    各表将删除的行数，按删除行数占比估算释放空间，不改动数据。

## 查询

- `stats_view(range, device_ids, local_id)`：`week / month / year / all` 转成与前端一致的本地零点日
  （`week` 从周一算），SQL 过滤 `day >= 起始日` 并聚合房间；`active_days` 为范围内有非零记录的日期数；
  设备清单按总时长降序、并列时本机在前，本机即使无数据也保留；`device_ids` 只保留仍存在的设备。
- `follow_activity(days, local_id)`：只查 `device = 本机` 且 `day >= cutoff_day`（cutoff 当天整天计入），
  按房间输出 `score = ln(1 + visits + ms / 600000)`、`minutes = round(ms / 60000)`。
- `report_periods()`：`SELECT substr(day, 1, 7) ... WHERE ms > 0 OR visits > 0 GROUP BY month`，返回有数据的
  月份倒序（`YYYY-MM`）与由月份前四位得到的年份倒序（`YYYY`）。是否已到推出时间由前端判断。
- `report_load(period)`：`period` 为 `YYYY`（1 月 1 日至 12 月 31 日）或 `YYYY-MM`（当月），非法格式报错；
  报告不落库，实时聚合并返回完整结构；进程内缓存最近 8 份（键为期间与当天日期），统计写入、合并或清空后
  缓存失效。`daily` 参与以下三次查询：
  - 一次查询取本期与上期有效日（`WHERE (day BETWEEN 本期) OR (day BETWEEN 上期) GROUP BY day`），Rust 按日期
    拆分后派生总览、日均、`prev_*`、星期分布（`weekdays` 周一为 0）与 `longest_streak` 及起止日。
    `active_days` 为有效天数，`room_count` 为去重房间数，`avg_daily_ms = total_ms / active_days`，
    `elapsed_days` 为区间起点到 `min(区间终点, 今天)` 的自然日数。
  - `room_aggs` 分三步组装房间汇总：`daily` 用 `WHERE day BETWEEN` 走 `idx_daily_day` 按 `(platform, room_id)`
    聚合本期 `ms` / `visits` / 观看天数；`GROUP BY platform, room_id` 取 `MIN(day)` 得历史首看日（按主键前缀
    分组）；再读 `rooms` 的昵称 / 头像 / 封面。由此派生 `platforms`、`top_rooms`（前 10）、`companion`
    （首看日最早）、`new_rooms`（前 5）与 `new_room_count`。`areas`（前 8）单独按 `area_daily` 的 `day` 范围
    汇总本期 `ms` / `visits`（跨平台合并同名分区，只保留有数据的行，按 `ms` 降序、分区名升序），不依赖
    `rooms.area`。
  - 一次按设备汇总 `daily` 得 `devices`。`hours` / `hour_visits` 从 `hourly` 按小时汇总（无数据全 0）；
    `session_count` / `session_avg_ms` / `session_longest` 取 `sessions` 中 `started_at` 落在区间内且
    `ms > 0` 的会话条数、平均与最长一条（带平台、房间与昵称，`ms` 相同时取 `started_at` 较晚的一条）。
- 观看记录页取 `history_load` 全量到前端内存 `state.history`（按时间倒序），列表按 120 条分批渲染；需要按
  日期或平台筛选时直接查 `history` 表即可（`idx_history_watched` 满足时间排序）。

## 迁移

### `stats.json` → `rooms` / `daily`

首次打开且 `user_version = 0` 时，在一个 `IMMEDIATE` 事务内建表并读取同目录的 `stats.json`：

- 文件不存在或 JSON 解析失败：跳过导入，建空库并写当前结构版本；旧文件原样保留。
- 成功：导入 `rooms` 全部字段与 `daily` 全部有效日期、设备；非法日期丢弃；`daily` 缺 `dev` 但有汇总数的日期
  以 `device = ''` 保留。
- 旧 `stats.json` 原样保留作备份；是否已迁移只看 `user_version`，不会重复导入。
- 旧 `stats.json` 中 `total_ms / visits` 可能大于 `SUM(daily)`，导入时原样保留。

### `localStorage` 观看记录 → `history`

前端 `initHistory()` 在应用启动、渲染页面前执行：

- 启动时 `core/legacy-storage.js` 先把旧前缀 `simple-live.*` 的存储键整体搬到 `starveil.*`；
  随后读取旧键 `starveil.history.v2`（`data/store/history.js`），逐条规范化为 snake_case 后调用
  `history_merge(entries, false)` 合并进数据库，成功后删除旧键；失败保留旧键，下次启动重试。
- 迁移是幂等的：重复导入同一批记录只会按 `watched_at` 合并，不产生重复行。
- 浏览器演示模式（无 Tauri 后端）继续用该 localStorage 键保存观看记录。

### 数据库版本升级

`PRAGMA user_version` 记录结构版本：`1` 为 0.14.0 的首版五张表，`2` 为 0.14.1 起新增 `rooms.avatar`、
`history.avatar`、`areas` / `area_daily`，`sessions` 增加 `area` 并改自然主键。v1 库首次打开在一个
`IMMEDIATE` 事务内升级到 v2：

- 给 `rooms` / `history` 用 `ALTER TABLE` 补 `avatar TEXT NOT NULL DEFAULT ''`。
- 建 `areas` / `area_daily`。
- 按旧 `sessions` 建临时表 `sessions_v2`（自然主键 + `area`），`INSERT OR IGNORE` 搬入旧会话，`area` 取
  `rooms.area`（无则空串），替换原表并重建两个索引。
- `backfill_areas`：清空分区表，从 `daily JOIN rooms` 按 `rooms.area` 非空行汇总回填 `areas` 与
  `area_daily`。旧数据没有逐条会话分区，历史时长统一归到房间当前分区；之后的新会话按进房分区记录。
- 旧 `rooms.visits` 等累计值保持不变。

`version = 2` 但缺少 `areas` 表的库打开时按同一流程补齐（不重复补头像列，按需重建会话表并回填）。

## 同步包与局域网

- 同步包 v3 的 `t`（统计）表第 10 列带房间当前分区，新增 `ar`（分区统计，含 `areas` 与按设备日明细）、
  `ho`（小时统计）、`se`（会话，`started_at` 保留毫秒）；旧包缺这三段时解码不写对应字段，合并时不动本机
  分区、小时与会话表。局域网 `POST /sync/stats` 直接交换完整 `Stats`（`v = 3`）：对端 `merge_incoming` 合并
  后返回合并快照，本机 `merge_back` 再并回，协议仍是 JSON；数据库只承担本机存储。
- 分区、小时、会话进入同步包后包体随使用时长增长，仍整体 gzip；局域网单次请求有 16 MB 上限，历史很长时可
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

-- 年度分区排行（按分区日表汇总，同一主播换分区分别计算）
SELECT area, SUM(ms) AS ms, SUM(visits) AS visits
FROM area_daily
WHERE day >= '2026-01-01' AND day < '2027-01-01'
GROUP BY area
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
