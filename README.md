<p align="center">
  <img src="web/assets/logo.png" alt="Starveil" width="120">
</p>

<h1 align="center">Starveil</h1>

<p align="center"><strong>把喜欢的直播，放在同一幕</strong></p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.14.1-blue" alt="版本">
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20Android-green" alt="平台">
  <img src="https://img.shields.io/badge/license-GPL--3.0-orange" alt="许可">
  <img src="https://img.shields.io/badge/Tauri-2-red" alt="Tauri">
</p>

用 **Tauri 2 + WebView** 写的聚合直播客户端，支持哔哩哔哩 / 斗鱼 / 虎牙 / 抖音 / 快手的
推荐、分类、搜索、直播间与播放。界面是纯 HTML / CSS / ES Modules（无前端框架），
播放走 mpegts.js（FLV）与 hls.js（HLS），协议层是 Rust 的 [`live_core`](src-tauri/live_core)。

> 非官方第三方客户端，仅供学习交流 · Windows 10/11 x64 · Android 8.0+（arm64-v8a） · GPL-3.0

## 目录

- [功能](#功能)
- [快速开始](#快速开始)
- [截图](#截图)
- [技术栈](#技术栈)
- [运行与构建](#运行与构建)
- [目录结构](#目录结构)
- [后端命令](#后端命令)
- [文档](#文档)
- [已知限制](#已知限制)
- [排查](#排查)
- [许可与致谢](#许可与致谢)
- [免责声明](#免责声明)

## 快速开始

```bash
git clone https://github.com/banlany/Starveil.git
cd Starveil/src-tauri
cargo tauri build --no-bundle      # 产物：target/release/starveil.exe
```

环境要求（Rust 1.95、cargo-tauri 2.6+、Android SDK/NDK）与调试方式见 [运行与构建](#运行与构建)。

**直播间快捷键**

| 按键 | 作用 |
| --- | --- |
| `F` / 双击画面 | 全屏 |
| `D` | 开关弹幕 |
| `S` | 静音 |
| `Esc` | 返回 |
| `↑` / `↓` / 画面滚轮 | 调音量 |
| 触屏左半屏上下滑 | 调亮度 |
| 触屏右半屏上下滑 | 调音量 |

![首页](docs/img/home.png)

## 功能

- **平台**：五站推荐 / 分类 / 搜索 / 直播间 / 播放。五站都有弹幕，
  快手走移动端评论 feed 轮询（只有评论）；抖音搜索需要先登录，快手不支持按昵称搜索主播。
- **播放**：FLV 走 mpegts.js、HLS 走 hls.js，线路菜单标出协议；清晰度与线路切换、
  断流自动换线重连；另有**只播放音频**、**延迟播放**（0 ~ 20 秒抗抖动缓冲）、
  **同屏播放**（B 铺满画面、当前房间缩为小窗，可互换主次）。
- **弹幕**：Canvas 2D / WebGPU 渲染 + 按像素区间避让（Worker + 离屏画布、位图缓存与包围盒裁剪），
  支持颜色、字号、粗细、字体、不透明度、描边、显示区域、行数、五档滚动速度、帧率上限、
  重复过滤、重复合并与关键词屏蔽；合并开启时同一条弹幕在屏上只留一条，尾部标 ×N 并随新消息增长，
  离开屏幕后从 ×1 重新计数。性能档位（平衡 / 流畅 / 极速）。亚像素渲染让高刷屏上的运动连续；
  性能浮窗分「流畅度」（出帧达成率、卡顿丢时）与「拥塞程度」（近 5 秒延迟 / 丢弃）两组，
  并给出屏幕刷新率与出帧率对照；出帧节拍类读数只作参考。
  大表情按 1 ~ 5 行显示并按实际占用轨道避让。弹幕流与直播流互相独立，
  暂停、缓冲、断流重连、未开播都不影响弹幕接收。
- **直播间**：右侧聊天面板分 聊天 / SC / 关注 / 设置 四栏，SC 分「正在显示 / 历史」；醒目留言横屏浮在画面左下角，竖屏浮在聊天区顶部；SC 设置可把舰长 / 钻粉播报与斗鱼大礼物一并视为 SC；
  顶栏的关注按钮打开关注列表，全屏时以居中弹窗显示；底部控制条为三段式（音量 · 时间 / 画质 / 线路 / 弹幕 / 设置 · 全屏），窄屏按优先级收起；
  单击唤出控件；快捷键与触屏手势见 [快速开始](#快速开始)。
  弹幕与聊天区设置里的**本地弹幕**为所有平台提供输入框，发出的内容只在本机弹幕层与聊天区显示，
  不发送到平台；自己发的弹幕带主题色方框，聊天区记为「我：」。
- **首页 / 分类 / 搜索**：封面卡网格（平台角标、标题、主播、人气）与「加载更多」；
  卡片支持右键 / 长按菜单：打开直播间、关注、不看主播、不看分区；卡片右上角也可直接**屏蔽主播**，被屏蔽的人不再出现在主页与分区直播，搜索仍能搜到；
  分区直播顶栏可屏蔽当前分区，被屏蔽的分区也不再出现在主页与分区直播；
  名单在「我的 → 数据 → 屏蔽设置」里分「屏蔽主播」「屏蔽分区」两个页签管理；
  分类页一级分区 + 二级图标网格，二级分区可加入书签，书签页按平台分组并显示分区图标，
  随本机备份与同步包导出；搜索支持关键词、房间号、直播间链接与主播模式。
- **关注**：关注 / 取关（二次确认）、标签管理（刷新按钮右侧）、按直播状态或平台筛选、网格 / 列表切换、
  按本机近 7 天 / 近 15 天 / 全部的进房次数与观看时长排序、导入导出。
- **观看记录与统计**：记录 / 统计两个视图，统计按本周 / 本月 / 今年 / 全部聚合，
  给出总时长、次数、主播数、日均与主播时长排行。
- **观看报告**：年度报告 12 月 15 日起可看当年（统计 1 月 1 日至 12 月 31 日，随观看持续更新），
  月度报告每月 1 日起可看上个月，往期可在报告页内切换；汇总时长与观看天数、平台与设备分布、
  常看主播、月 / 日观看节奏、星期偏好、最长连续观看、时段分布、分区偏好、陪伴最久与新发现主播、
  单次观看统计与关键词总结，上线时由顶栏下方的统一提示条提醒。
- **数据同步**：本机备份、局域网直连（同 Wi-Fi 自动发现）、WebDAV（跨网络）。
  局域网同步带协议版本号，两端不一致时在设备列表提示并禁用按钮。对选中的设备有两个操作：
  「推送配置」由本机单向发给对方，选「覆盖」用开关打开的信息整类替换对方、开关关闭的不动，
  选「合并」对开关打开的类别单条覆盖、多条合并，开关关闭的不动；
  「同步观看记录」双向合并，连同观看统计与统计里的设备名一起互相同步。
  同步包内容七项可勾选：关注与书签、观看记录与统计、弹幕显示设置、弹幕屏蔽词、屏蔽主播与分区、
  皮肤与高级外观默认带上，登录 Cookie 默认不带（携带时按平台覆盖）。
  同步包为 v3 紧凑格式并整体 gzip 压缩，局域网与 WebDAV 都压缩传输；v2 包仍可导入。
- **皮肤**：配色、圆角、阴影、字体、动效、图标质感、窗口按钮形态、压在视频上的浮层与悬停提示
  全部来自皮肤变量，组件样式只消费变量；深浅色是独立维度，皮肤可只提供一档并锁定。
  内置「星幕」（七种预设色 + 自定义色，深 / 浅双档）、「苹果」（浅色单档，macOS 红绿灯）
  与「OLED 影院」（纯黑单档，画面上的控件退成浮字）。
  主题色、界面字体、高级外观三组覆盖缺省开放，皮肤可逐项锁定：苹果皮肤三项全锁，
  OLED 影院锁定高级外观（密度与圆角固定）。可导入 JSON 皮肤包，只写差异变量即可做一套新皮肤。
  字段、变量总表与设计流程见 [皮肤设计指南](docs/skins.md)。
- **检查更新**：设置 → 关于 → 检查更新，查询 GitHub 最新 Release；有新版本时显示更新说明与下载页入口（打开 Release 页面），不在应用内下载。
- **页面缓存**：按资源依赖分类释放。需要平台资源的列表页离开后保留，默认 10 分钟、低内存档 1 分钟；
  关注与设置离开即释放，直播间离开即断开播放与弹幕连接。设置里可选内存管理等级或立即释放。
- **桌面外壳**：无边框 + 自绘 38px 标题栏，设置里可改用系统标题栏；关闭即退出、不驻留后台，可多开；
  窗口宽度小于 720px 时改用竖屏布局（底部 TabBar），最小窗口宽度 480px。
- **Android**：竖屏底部 TabBar、横屏左侧栏；直播间竖屏上下分栏，控件收进「更多」；
  系统画中画、屏幕方向与重力感应旋屏、系统栏跟随主题、返回键走应用内层级。

## 截图

| 首页 | 分类书签 | 直播间 |
| --- | --- | --- |
| ![首页](docs/img/home.png) | ![分类书签](docs/img/bookmark.png) | ![直播间](docs/img/room.png) |

| 关注 | 搜索 | 我的 |
| --- | --- | --- |
| ![关注](docs/img/following.png) | ![搜索](docs/img/searching.png) | ![我的](docs/img/user.png) |

> 图片可能过期，请以实际为准

## 技术栈

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 外壳 | Tauri 2 | Windows 用 WebView2，Android 用系统 WebView |
| 界面 | HTML / CSS / ES Modules | 无构建步骤，改完刷新即可 |
| 播放 | mpegts.js / hls.js | FLV over MSE 与 HLS |
| 弹幕 | 自研引擎 | Canvas 2D / WebGPU，按像素区间避让，亚像素渲染，重复合并 |
| 协议层 | Rust `live_core` | 五站详情、取流、推荐、分类、搜索、弹幕 |
| 流代理 | 内置 `127.0.0.1` 转发 | 补齐 CDN 需要的 Referer / CORS，到期换上游不断流 |

## 运行与构建

**环境**：Windows 10/11 x64、WebView2 运行时、Rust 1.95（`rust-toolchain.toml` 已固定）、
`cargo-tauri` 2.6+。构建 Android 另需 Android SDK / NDK 与 JDK 17。

```bash
cd src-tauri && cargo run                        # 开发：前端无构建步骤，资源直接嵌入
cargo tauri build --no-bundle                    # 打包：产物 src-tauri/target/release/starveil.exe
cargo tauri android build --apk --target aarch64 # Android 真机 / 发布
```

产物在 `src-tauri/gen/android/app/build/outputs/apk/`。`gen/android` 已入库，
**改包名后必须删掉重新 `cargo tauri android init`**。

**界面调试**：WebView2 的调试端口要用环境变量追加，直接传命令行参数不生效。
release 构建同样可以连，能读 DOM、截图、量帧率：

```bash
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333 --remote-allow-origins=*" \
  ./dist/starveil.exe
CDP_PORT=9333 node tools/cdp.mjs eval "document.title"   # eval / shot / reload / console
```

只调界面、不碰 Rust 命令时也可以走 Edge 预览：

```bash
python tools/serve.py 1420 web                   # 禁缓存的静态服务
# 另开 Edge 指向 http://127.0.0.1:1420/index.html?titlebar=1，加 --remote-debugging-port=9225
CDP_PORT=9225 node tools/cdp.mjs shot shot.png
```

需要 DevTools 面板时用 `--features devtools` 构建（`cargo build --features devtools`、
`cargo tauri android build --features devtools --target aarch64 --apk`）。

**数据位置**：桌面端存在 `%LOCALAPPDATA%\Starveil\WebView2`，删除该目录会同时清掉设置与登录态。
exe 同级存在 `portable.dat` 时按便携模式运行，数据与日志改存同级的 `data` 目录；
该目录不可写时仍用系统目录。Android 在应用私有目录 `/data/data/com.banlany.starveil`，卸载即清空。

## 目录结构

```
Starveil/
├─ src-tauri/
│  ├─ src/
│  │  ├─ lib.rs             状态、公共辅助函数、run() 与命令注册
│  │  ├─ main.rs            桌面入口（安卓入口是 lib.rs 的 mobile_entry_point）
│  │  ├─ commands/          按域拆分的 IPC 命令
│  │  │                     catalog / room / platform / danmaku / login / logs / sync / stats / report / clipboard
│  │  ├─ lan_sync.rs        局域网同步（UDP 发现 + HTTP 传输与观看统计互同步）
│  │  ├─ stats.rs           观看统计存储、聚合与合并
│  │  ├─ report.rs          年度 / 月度观看报告聚合
│  │  ├─ db.rs / history.rs 本机 SQLite 表结构迁移与观看记录
│  │  ├─ webdav.rs          WebDAV 同步
│  │  ├─ update.rs          检查更新（GitHub Release）
│  │  └─ flv / fonts / logging / win32.rs
│  ├─ gen/android/          Android 工程，MainActivity.kt 提供方向 / 小窗 / 系统栏桥接
│  └─ live_core/            直播协议层（五站）
├─ web/
│  ├─ index.html            首帧前按皮肤预涂 data-skin / data-theme
│  ├─ css/                  styles（外壳与变量）、pages（列表页）、settings / search / history /
│  │                        report / account / sync、room-stage / room-chat / room-panel、mobile
│  ├─ skins/                base.css 派生层、motion.css、<id>/skin.css
│  ├─ js/
│  │  ├─ app.js             装配外壳与路由，启动任务
│  │  ├─ app/               路由（entries / router）、外壳（chrome/：入口 / 标签条 / 横滑 / 导航）、
│  │  │                     页面缓存（pager）、页面动作（handlers）、窗口、快捷键、
│  │  │                     下拉刷新、免责声明
│  │  ├─ core/              debounce / motion / log / platform / legacy-storage
│  │  ├─ data/              api/（平台清单 / 图片 / 调用桥接 / 房间 / 系统 / 演示）、
│  │  │                     store/（设置 / 外观 / 关注 / 记录 / 统计 / 搜索 / 账号）、
│  │  │                     image-cache、device、抖音签名与表情
│  │  ├─ ui/                components/（文本 / 按钮 / 头像 / 卡片 / 卡片菜单 / 提示 / 浮层 / 导出）、
│  │  │                     icons、controls/（导航 / 分段 / 筛选 / 步进）、skeleton、
│  │  │                     tooltip、font-picker、titlebar、page-slide、swipe
│  │  ├─ cards/             room-feed、follow-sort、follow-refresh、blocked、favorites
│  │  ├─ player/            双播放器与缓冲
│  │  ├─ pages/             一级页面；pages/settings/ 拆分行构建与分区（sections/）、
│  │  │                     pages/follow/ 拆分工具条、筛选、列表、卡片、标签管理、存储与导入导出、
│  │  │                     pages/search/ 拆分最近搜索、直播间结果、主播结果与共用绘制
│  │  ├─ report/            观看报告：期间规则（period）、内容渲染（render）、上线提示（notices）、可用期查询（service）
│  │  ├─ room/              直播间按域拆分：frame / playback/（取流 / 时长 / 全屏）/
│  │  │                     chat-tabs / chat/（占位 / 关注 / settings/（面板与行）/ 发送框 / 页签视图）/
│  │  │                     menus（菜单与房间信息）/ stats-panel（播放统计、弹幕性能）/
│  │  │                     layout / sc / danmaku / danmaku-source / dual/（状态机 / 面板 / 小窗）/ delay /
│  │  │                     room-info / controls / boot / config
│  │  ├─ danmaku/           自研弹幕引擎：渲染路径（runtime）、engine/（入口 / 成条 / 布局 / 统计）、
│  │  │                     scheduler/（入口 / 队列 / 轨道 / 生命周期 / 统计）、位图（tex）、
│  │  │                     2D / DOM 后端、webgpu/（入口 / 管线 / 图集）、Worker
│  │  ├─ theme/             皮肤注册、皮肤包、覆盖项、皮肤图标
│  │  └─ sync/              同步包（bundle/：打包、清单与导入）与「数据同步」页（五节各一份）
│  └─ vendor/               mpegts.js、hls.js、cryptojs、qrcode、douyin-sign / douyin-abogus
├─ tools/                   check-skin / serve / cdp / shot / make_icon
├─ docs/                    前端要素命名、代码取名、皮肤协议与组件变量、弹幕引擎设计、平台协议
├─ dist/                    本机发布产物（可执行文件不入库）
└─ .github/workflows/       CI：Windows 与 Android 并行构建，手动触发
```

直播间以 `web/js/room/mount.js` 为编排入口：先由各 `room/*` 模块把函数注册到共享状态，
再按固定顺序初始化，页面行为与单文件版本一致。CSS 按加载顺序拼接，拆分不改变层叠关系。

## 后端命令

| 命令 | 说明 |
| --- | --- |
| `recommend` / `search` / `search_anchors` | 推荐、搜索直播间、搜索主播 |
| `categories` / `category_rooms` | 分类树、分类下直播间 |
| `open_room` / `play` / `probe_rooms` / `leave_room` | 房间详情与清晰度、按清晰度取直链与请求头、批量刷新房间状态、离开房间释放会话 |
| `douyu_qualities` / `douyu_play` | 斗鱼：提交 WebView 算好的签名换取清晰度列表与直链 |
| `douyin_query` | 抖音列表接口的签名串拼装（签名在 WebView 里算） |
| `start_danmaku` / `stop_danmaku` / `send_danmaku` | 弹幕订阅、停止与发送；消息走 `danmaku-batch`，状态走 `danmaku-status` |
| `resolve_input` | 链接 / 房间号解析 |
| `set_cookie` / `clear_cookie` / `login_status` | 登录态注入、清除与校验 |
| `open_login_window` / `capture_login` / `login_qr_generate` / `login_qr_poll` | 独立登录窗口、读取 Cookie、应用内扫码（B 站 / 斗鱼） |
| `webdav_test` / `webdav_upload` / `webdav_download` | WebDAV 探活与整包收发 |
| `check_update` | 查询 GitHub 最新 Release 并与当前版本比较 |
| `lan_sync_*` | 局域网同步服务的启停、设备发现、收件箱、对端推送与观看统计互同步 |
| `set_gpu_mode` / `gpu_mode` | 显卡加速模式（切换后需重启） |
| `set_screen_orientation` / `set_system_bar` / `set_immersive` / `enter_picture_in_picture` / `in_picture_in_picture` | 安卓方向、系统栏、沉浸模式与小窗 |
| `log_level` / `set_log_level` / `log_path` / `read_log` / `clear_log` / `share_log_text` / `open_log_dir` / `log_enabled` / `set_log_enabled` / `frontend_log` | 运行日志的读取、清空、分享、路径、级别、记录开关与前端写入 |
| `app_platform` / `list_fonts` / `copy_text` / `open_url` / `save_export_file` | 平台判断、字体列表、剪贴板、外部链接与导出文件保存 |
| `quit_app` / `exit_app` | 退出应用（`exit_app` 在安卓上走系统结束流程） |

## 文档

- [CHANGELOG.md](CHANGELOG.md)：版本变更记录
- [docs/ui-naming.md](docs/ui-naming.md)：前端要素命名（界面、区域、组件、弹层的统一叫法与代码定位）
- [docs/skins.md](docs/skins.md)：皮肤协议（注册表字段、变量契约、新增皮肤步骤）
- [docs/skin-components.md](docs/skin-components.md)：按界面区域查组件消费的变量，附常用配方
- [docs/danmaku-engine.md](docs/danmaku-engine.md)：弹幕引擎的数据模型、避让判定与热更新规则

## 已知限制

- **播放内核**：FLV 走 mpegts.js、HLS 走 hls.js，画质切换细节与原生 mpv 不完全一致；
  虎牙与斗鱼只提供 FLV（没有可用的 HLS 出口）。
- **HLS 线路**：m3u8 与分片直接交给 hls.js，不带 Referer / UA。B 站与抖音实测不校验，
  照常播放；校验 Referer 的平台只提供 FLV，所以影响面有限。
- **快手弹幕**走移动端评论 feed 轮询：有评论与在线人数，没有礼物、醒目留言与进房公告；
  匿名即可，不需要登录态。
- **搜索**：抖音房间搜索需要先登录抖音账号；快手搜索调 `search/liveStream`，接口异常时提示
  「快手搜索暂时不可用」，且不支持按昵称搜索主播，可直接粘贴直播间链接。
- **本地弹幕**只在本机显示：不进平台弹幕系统，也不会出现在别人的屏幕或平台侧。
- **抖音**：列表接口的在线人数是「1.2 万」这类展示串，解析不出数字时卡片人气留空；
  某个档位缺直链时回退到同一清晰度的其它档，档位名与实际码流可能不一致。
- **斗鱼**：直链带 `expire=300`，到期由代理换上游并重组 FLV，接缝处丢约 1 秒画面；
  网页端拿不到「原画 2K」这一档，清晰度列表按接口返回展示。
  清晰度列表要现算签名，重新进房刷新详情时若这一步失败，这一轮取不到流，再点一次刷新即可。
- **Android**：斗鱼弹幕走 8601 明文端口，个别企业 / 校园网会拦截；
  退到后台会暂停播放，不支持后台听声；编解码取决于系统 WebView 版本。
- **桌面**：自绘标题栏失去了 Windows 原生的贴边吸附，改用系统标题栏后恢复；关闭即退出，没有托盘常驻与后台播放。
- **数据**默认只在本机。只有配置了 WebDAV 并手动触发（或显式打开自动拉取）时才会上传同步包，
  默认不含 Cookie（勾选「同步登录状态」后才带）。局域网同步在打开「数据同步」页时启动监听，
  之后一直运行到应用退出（HTTP 23244 / UDP 23245）。交换同步包要带配对令牌：
  令牌每次启动随机生成、随局域网广播下发，网页拿不到广播，跨域也只允许应用自身的来源，
  同一 Wi-Fi 下的浏览器读不到数据；推送的配置包进入对方收件箱后需在同步页手动确认应用。

## 排查

- **窗口全黑**：部分环境下 WebView2 的 GPU 进程起不来。程序建窗前会检测进程是否处于 Job 中，
  是则自动关闭 GPU 沙箱并记住结论（`%LOCALAPPDATA%\Starveil\gpu-sandbox-broken.flag`）。
  需要手动控制时用 `STARVEIL_FORCE_GPU_SANDBOX=1` 或 `STARVEIL_DISABLE_GPU_SANDBOX=1`。
- **运行日志**：Windows 在 `%LOCALAPPDATA%\Starveil\starveil.log`（便携模式在 exe 同级 `data`），Android 在
  `/data/data/com.banlany.starveil/files/logs/starveil.log`。设置 → 关于 → 运行日志里可以直接查看、
  复制、分享或清空，也能临时切到「调试」级别；单文件超过 512KB 轮转为 `starveil.log.1`，
  只保留上一份。记录内容含请求失败、播放器错误、弹幕断连、panic 与前端未捕获异常，
  不含 Cookie。反馈问题时请附上。日志级别也可在启动前用 `STARVEIL_LOG=debug|info|warn|error` 指定。
  同一面板可关闭记录：关闭后不再写入新内容，已有日志保留，状态在重启后仍有效。
- **画面比所选档位低**：先确认设置 → 账号里该平台是已登录。斗鱼按登录态与设备号分配码流，
  身份对不上时档位名不变、实际给低码率流。日志里有一行
  `[douyu] 取流 … 清晰度=原画1080P60 登录=是 直链=xxx.flv`，直链带 `_4000`、`_900`
  后缀即表示被降档，没有后缀是正常原画。
- **Chromium 自身日志**：设 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--enable-logging --v=1 --log-file=<路径>`。

## 许可与致谢

本项目是独立仓库，不是原项目的官方分支。界面结构、交互与平台图标参考
[`dart_simple_live`](https://github.com/xiaoyaocz/dart_simple_live)（GPL-3.0），
五站取流相关实现另参考 [June6699 的 fork](https://github.com/June6699/dart_simple_live)；
各平台的房间信息、清晰度、取流签名与弹幕编解码移植自 `simple_live_core`，
因此本项目属于衍生作品，沿用 **GPL-3.0**，完整源码见 [LICENSE](LICENSE)。
协议层各文件的来源、素材与商标说明见 [THANKS.md](THANKS.md)。

依赖：[mpegts.js](https://github.com/xqq/mpegts.js)（Apache-2.0）、
[hls.js](https://github.com/video-dev/hls.js)（Apache-2.0）、
CryptoJS（MIT）、qrcode-generator（MIT）。

## 免责声明

本项目仅用于个人学习与技术研究，不提供、不存储、不转播任何直播内容，也不绕过平台的付费或登录限制。
所有视频流、弹幕、封面与商标归各平台及主播所有。请遵守所在地区法律法规与平台服务条款，
请勿用于商业用途；因使用本项目产生的后果由使用者自行承担。
