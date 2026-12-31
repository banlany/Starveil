# 前端要素命名

> 讨论界面时的统一叫法。说「Home Grid」「Scope Note」时不用再补一句「就是那个……」，
> 也不用去翻 CSS。英文名是唯一叫法，中文名只是对照，写 issue、提交信息、评审意见都用英文名。
> 代码定位一列指向真正实现它的地方，改名不影响那边。

## 目录

1. [怎么用](#1-怎么用)
2. [层级与后缀](#2-层级与后缀)
3. [外壳 Shell](#3-外壳-shell)
4. [页面 Screen](#4-页面-screen)
5. [区域 Region](#5-区域-region)
6. [组件 Component](#6-组件-component)
7. [弹层 Overlay](#7-弹层-overlay)
8. [直播间层 Room Layer](#8-直播间层-room-layer)
9. [设置页分区 Settings Section](#9-设置页分区-settings-section)
10. [同步页 Sync](#10-同步页-sync)
11. [旧叫法对照](#11-旧叫法对照)
12. [代码定位速查](#12-代码定位速查)

---

## 1. 怎么用

- **只有一套叫法**。同一件东西在文档、对话、代码注释里用同一个英文名；中文名随语境，可以口语化。
- **粒度到「看得见的一块」**。比「页面」小、比「一个 div」大：一张卡片、一条提示、一排开关都算。
- **名字描述职责，不描述位置**。叫 `Block Button` 而不是 `Cover Top Right Button`，这样它挪位置也不用改名。
- **不追求与 CSS 类同名**。类名是样式实现，命名是交流语言；两者对得上更好，对不上以本文为准。
- **卡片与相邻卡片或控件之间保留间距**。相邻分组、工具卡、结果条与提示条不能紧贴；组间距走 `--group-gap`，卡片间距走 `--card-gap`，卡片内提示条与按钮走固定上间距。

## 2. 层级与后缀

| 层级 | 含义 | 命名示例 |
| --- | --- | --- |
| **Shell** | 跨页面常驻的外壳 | Rail、Topbar、Titlebar |
| **Screen** | 一个路由对应的整页 | Home Screen、Settings Screen |
| **Region** | 页面里的一块区域，通常可滚动或有独立边界 | Home Grid、Chat Panel |
| **Component** | 可复用的小件，可能出现在多个 Screen | Room Card、Empty State、Switch |
| **Overlay** | 浮在页面之上的层 | Modal、Menu、Toast |
| **Layer** | 直播间舞台上的叠层 | Danmaku Layer、SC Float Layer |

后缀约定：`Button` / `Toggle` / `Switch` 可点；`Row` 是一行；`Card` 是带边框的块；
`Note` 是说明性文字块；`Hint` 是弱提示；`Bar` 是横条；`Panel` 是较大的容器；`Layer` 是叠层。

## 3. 外壳 Shell

| 英文名 | 中文叫法 | 代码定位 | 说明 |
| --- | --- | --- | --- |
| Titlebar | 自绘标题栏 | `.titlebar` / `titlebar.js` | 桌面独有；移动端由 `html.is-mobile` 隐藏 |
| Window Controls | 窗口按钮组 | `#tb-min` `#tb-max` `#tb-close` | 最小化 / 最大化 / 关闭，图形由 `winIcon` 画 |
| Resize Handles | 缩放热区 | `.resize-handle[data-direction]` | 无边框窗口的四边八角 |
| Rail | 侧栏 | `.rail`、`.rail-btn[data-nav]` | 桌面在左；移动端整体挪到底部当 Tab 栏 |
| Rail Item | 侧栏项 | `data-nav="home\|follow\|category\|settings"` | 首页 / 关注 / 分类 / 我的 |
| Main Column | 主列 | `.main` | 顶栏 + View |
| Topbar | 顶栏 | `.topbar` / `#topbar` | 只有首页与分类页有 |
| Refresh Button | 顶栏刷新 | `#topbar-refresh` | 触发首页重新拉推荐 |
| Bookmarks Tab | 书签标签 | `#topbar-favorites` | 固定在顶栏左侧，不参与平台标签的横滑；与平台标签共用一条下划线 |
| Tab Strip | 平台标签条 | `.platform-tabs` / `#platform-tabs` | 哔哩哔哩 / 斗鱼 / 虎牙 / 抖音 / 快手 |
| Nav Tab | 导航标签 | `.nav-tab` | 平台标签、书签与直播间聊天页签共用；下划线 `.tab-underline` 由 `ui/controls/` 的 `createNavUnderline()` 定位 |
| Search Entry | 顶栏搜索入口 | `#topbar-search` | 进 Search Screen |
| View | 页面容器 | `#view` | 整页切换与横滑都在这里 |
| Notice Root | 提示条容器 | `#notice-root` | 位于顶栏下方，只在带导航的一级页显示 |
| Notice Bar | 统一提示条 | `.notice-bar`，`web/js/ui/components/notice.js` | 应用内统一提示：`publishNotice()` 入队，按类型（info / success / warning / feature / report）配色，按优先级一次显示一条；已读或关闭按 id 记在 `starveil.notices.v1` |
| Overlay Root | 弹层根 | `#overlay-root` | Modal / Menu 的挂载点 |
| Toast Root | 提示根 | `#toast-root` | Toast 的挂载点 |

## 4. 页面 Screen

`PAGES` 里的八个路由，一一对应。`level` 是页面层级，决定缓存怎么留、地址怎么排：
一级页由侧栏进入并互相切换，二级页挂在某个一级页下面，直播间是第三级。

| 英文名 | 中文叫法 | 路由 | 层级 | 实现 |
| --- | --- | --- | --- | --- |
| Home Screen | 首页 | `home` | 1 | `web/js/pages/home.js` |
| Category Screen | 分类页 | `category` | 1 | `web/js/pages/category.js` |
| Follow Screen | 关注页 | `follow` | 1 | `web/js/pages/follow/index.js` |
| Settings Screen | 我的 / 设置 | `settings` | 列表 1、分区 2 | `web/js/pages/settings.js` |
| Category Rooms Screen | 分区直播 | `categoryRooms` | 2 | `web/js/pages/category-rooms.js` |
| Search Screen | 搜索页 | `search` | 2 | `web/js/pages/search/index.js` |
| Report Screen | 观看报告 | `report` | 2 | `web/js/pages/report.js`（`params.period` 为 `YYYY` 或 `YYYY-MM`） |
| Room Screen | 直播间 | `room` | 3 | `web/js/room/mount.js` |

层级地址由 `web/js/app/pager.js` 保存标题，`web/js/app/router.js` 维护，显示在「其他设置 → 内存管理」的「当前路径」。

> 「分区直播」指某个二级分类下的直播间列表，不是「视频流」。历史文档里出现过的「分区视频流」一律按这个改。

## 5. 区域 Region

### 5.1 Home Screen

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Status Line | 状态行 | `.home-status`：状态灯 + 平台名 + 失败重试 |
| Sort Toggle | 排序切换 | `.sort`（按人气排序） |
| Home Grid | 推荐网格 | `.room-grid` |
| Home Tail | 尾部区 | `.home-tail`：spinner / 加载更多 / 到底提示 / 全屏蔽提示 |

### 5.2 Category Screen

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Bookmarks View | 书签视图 | 分类页默认视图，入口是顶栏的 Bookmarks Tab |
| Bookmark Card | 书签卡片 | `.fav-icon` `.fav-main` `.fav-name` `.fav-meta` `.fav-remove` |
| Platform Category View | 平台分类视图 | `.category-section` |
| Category Section | 分类分组 | `.category-title` + `.category-grid` |
| Category Item | 分区项 | `.category-item`（图标 + 名称） |

### 5.3 Category Rooms Screen

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Subpage Header | 二级页返回栏 | `subpageHeader()`，`web/js/app/router.js`：返回 + 标题 + 右侧操作 |
| Rooms Grid | 直播间网格 | `.room-grid`（`.category-rooms-body`） |
| Tail | 尾部区 | spinner / 加载更多 / 空态 |
| Floating Refresh | 悬浮刷新 | `#cat-fab`（`.floating-refresh`） |
| Bookmark Toggle | 分区书签开关 | 顶栏 `bookmark` 图标，选中时 `.is-on` 填实 |

### 5.4 Follow Screen

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Follow Sticky Header | 吸顶头部 | `.follow-sticky` + `.follow-sticky-sentinel` |
| Follow Toolbar | 标签工具行 | `.follow-toolbar`：标签、计数、模式 |
| Follow Card | 关注卡片 | `followCard()`，`web/js/pages/follow/card.js`；`.follow-card`；卡片模式下 `.follow-status` 是主播名前的直播状态圆点（绿色直播中、灰色未开播与未确认），左上角 `.star-btn`、右上角 `.remove-btn` 常态显示 |
| Tag Picker | 标签选择 | `.tag-picker-*` |
| Tag Manager Dialog | 标签管理弹窗 | `openModal({ title: '标签管理' })` |
| Remove Button | 取关按钮 | `.remove-btn`，先弹 Confirm Dialog |

### 5.5 Search Screen

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Search Row | 搜索行 | `.search-top` / `.search-row` / `.search-bar` |
| Type Switch | 搜索类型 | `.search-type`（直播间 / 主播） |
| Search Tabs | 平台切换 | `.search-tabs` + `.nav-tab`：48px 高的导航标签，与顶栏同源 |
| Search Body | 结果区 | `.search-body` |
| Anchor Row | 主播行 | `.anchor-*`（主播搜索结果） |

> 搜索页不提供 Block Button：被屏蔽的主播要能在这里找回来。

### 5.6 Report Screen

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Period Switcher | 期间切换条 | `.report-periods` / `.report-period-chip`（当前 `.is-active`），有数据的年度在前、月份倒序 |
| Report Hero | 报告封面 | `.report-hero`：范围标签、标题、一句话说明、主数字（时长）与累计信息 |
| Overview Stats | 总览卡 | `.report-stats` / `.report-stat`，脚注 `.report-note` 写活跃度与对比 |
| Rank List | 排行条 | `.report-ranks` / `.report-rank`（平台分布 / 分区偏好 / 观看设备共用） |
| Top Rooms | 常看主播 | `.report-star`（最常看一位）+ `.report-rooms` / `.report-room-row` |
| Rhythm Chart | 节奏柱图 | `.report-chart-card` / `.report-bars`：年度按月（`.is-months`）、月报按日（`.is-days`）、星期偏好（`.is-weekdays`）、小时分布（`.is-hours`） |
| Record Cards | 纪录卡 | `.report-records` / `.report-record`（最投入的一天、最活跃星期、最长连续、时段、单次观看） |
| Feature Cards | 陪伴与发现 | `.report-features` / `.report-feature-card`（陪伴最久、新发现主播） |
| Summary | 关键词总结 | `.report-tags` / `.report-tag` + `.report-summary-text`；规则关键词由 `render.js::buildHighlights()` 生成 |
| Empty Note | 数据缺失说明 | `.report-empty-note`：小时 / 会话只有本版本起才有明细时提示 |

### 5.7 Settings Screen

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Settings Shell | 设置外壳 | `.settings-shell` |
| Profile Row | 头像行 | `.profile-row`（logo、昵称、箭头） |
| Group List | 分组列表 | `.settings-list` + `SETTINGS_GROUPS`，窄屏的「我的」一级页：每组一行 `Section Label` 加一张 `.settings-group`，组内是 `Action Row` |
| Settings Frame | 两栏框架 | `.settings-frame`（宽屏） |
| Side Nav | 分区侧栏 | `.side-nav` `.side-item` |
| Pane Head | 内容区标题栏 | `.pane-head`：返回 + 标题 |
| Section Pane | 分区内容 | `.settings-pane` / `.settings-content` |
| Setting Row | 设置行 | 标题 + 说明 + 右侧控件 |
| Setting Info | 只读信息行 | `setting-info`（不可点，展示数值） |
| Action Row | 操作行 | `.setting-row`，由 `config.kind` 决定右侧图标：`page` 右三角、`external` 方框加右上箭头、`run` 圆圈播放 |
| Row Action | 行内动作按钮 | `.row-action`；`external` 与 `run` 只有这块响应点击 |
| Section Label | 组名 | `.settings-group-label` / `appendSection()` | 每个分区的每块内容上方都有一行，说明这一块讲什么，同时撑开与上一块的间距。块可以是 `.settings-group`、`.tool-card`，也可以是网格或列表；条数写在组名里，如 `观看记录（14 条）` |
| Radio Row | 单选选项行 | `createRadioRow()` / `.setting-row.is-option` / `.radio` | 父行下面的子行：标题（可带描述、色点与补充说明）在左、标记在右，行更矮、左侧缩进、彼此不画分隔线。由 `Radio Group` 产出，不单独用 |
| Radio Group | 单选组 | `createRadioGroup()`，`web/js/pages/settings/shared.js` | 父行（`.setting-row.is-radio-parent`：浅色底，标题与当前取值，不用箭头）加全部展开的选项行；一组合计相当于一个设置行。皮肤、显示主题、动效、卡片大小、界面字号、内存管理、屏幕方向共用；默认皮肤在选中行末出主题色对号，其余皮肤出圆点 |
| Report Entry | 观看报告入口 | `.history-report`，`web/js/pages/settings/history.js`：观看记录页顶部的年度 / 月报快捷按钮，没有可看报告时隐藏 |
| View Toolbar | 分区视图顶栏 | `.settings-view-toolbar` / `.settings-view-pane`：观看记录、屏蔽设置页内分段切换所在顶栏与下方随切换替换的内容区；`.settings-pane` 是两栏布局的内容滚动区，不复用 |

### 5.8 Room Screen

见 [§8](#8-直播间层-room-layer)。

## 6. 组件 Component

| 英文名 | 中文叫法 | 代码定位 | 备注 |
| --- | --- | --- | --- |
| Room Card | 直播卡片 | `createRoomCard()` | 整块底色 + 1px 细边，圆角只到封面，文字留 12px 内边距（手机 8px）；首页、分区、搜索共用 |
| Room Grid | 卡片网格 | `createRoomGrid()` | 一次成批渲染用 `createRoomGrid()`；分页追加走 Room Feed |
| Room Feed | 分页直播列表 | `createRoomFeed()`，`web/js/cards/room-feed.js` | 首页与分区直播共用：屏蔽过滤、按 `room_id` 去重、推进页码、画页脚；数据槽由页面持有 |
| Cover | 封面 | `.cover` / `.cover-img` / `.cover-fallback` | 加载失败走 fallback 底色 + 标题 |
| Cover Badge | 封面角标 | `.live-badge` | 平台图标，兼作开播状态 |
| Block Button | 屏蔽按钮 | `.cover-block` | 圆圈斜杠；点击先弹 Confirm Dialog |
| Room Title | 卡片标题 | `.room-title` | |
| Room Meta | 卡片信息行 | `.room-meta`：头像 + 主播名 + 在线人数 | |
| Platform Badge | 平台徽标 | `.live-badge.with-platform` + `.badge-text` | 封面左上角，图标加平台简称；只在全平台搜索时带简称 |
| Platform Chip | 平台胶囊 | `platformChipHtml()`，`ui/components/cards.js` | 主播搜索结果里标出平台 |
| Cards In | 批次入场 | `.cards-in` | 翻页追加的一批卡片同时淡入，不按序号排队；播完摘掉标记 |
| Card Leave | 退场动画 | `.card-leave` | 屏蔽后原地淡出 |
| Skeleton Grid | 骨架网格 | `skeletonGrid()`，`web/js/ui/skeleton.js` | 文字区复用 `.room-title` / `.room-meta`，卡片与真实卡片同宽同高；挂载后用 `fitSkeletons()` 按真实列数补满视口 |
| Skeleton Bar | 骨架条块 | `.skeleton-bar` / `.skeleton-dot` | 只填空，不参与定高 |
| Skeleton Veil | 骨架覆盖层 | `veil()` / `dismissVeil()` | 盖在正片上方淡出，两者交叉；内边距继承父容器 |
| Skeleton Follow | 关注页骨架 | `skeletonFollow()` | 卡片模式与列表模式各一套，头像边长由页面传入 |
| Skeleton Chat | 聊天区骨架 | `skeletonChat()` | 进房到首条弹幕之间 |
| Spinner | 转圈 | `createSpinner()` | |
| Load More | 加载更多 | `createLoadMore()` | |
| List End | 到底提示 | `.list-end` | |
| Empty State | 空态 | `createEmptyState()` | 图标 + 标题 + 说明 + 可选按钮；`compact` 为紧凑版 |
| Page Error | 错误块 | `.page-error` | 文案 + 重试 |
| Toast | 轻提示 | `showToast()` | info / success / error 三色，右下（移动端居中偏下）；短暂操作反馈 |
| Notice Bar | 统一提示条 | `publishNotice()` / `dismissNotice()`，`web/js/ui/components/notice.js` | 停留且可带动作的提示（信息 / 成功 / 提醒 / 新功能 / 观看报告），见 §3 |
| Search Hint | 计数提示 | `.search-hint` | 「共 N 位主播被屏蔽」这类 |
| Avatar | 头像 | `avatarHtml()`，`ui/components/media.js` | 无图时按名字生成 |
| Platform Icon | 平台图标 | `platformIconHtml()`，`ui/icons.js` | |
| Switch | 开关 | `createSwitchButton()` / `.switch` | 唯一出口：`role="switch"` + `aria-checked`；点击先翻转再交给 `onToggle`，返回 false 时回滚（取消确认） |
| Switch Row | 开关行 | `createSwitchRow()` / `.setting-row` | 标题（可带描述）在左、开关在右；设置页与数据同步页共用 |
| Button | 按钮 | `buttonHtml()` / `.btn` | 统一出口：`variant` 取 primary / ghost，`small` 小号，`danger` 危险动作，`nav` 去描边，其余属性走 `attrs` |
| Segmented Group | 分段筛选 | `createSegGroup()` / `.seg` / `.seg-item` | 关注页直播状态、记录页视图与时间范围、账号页平台、同步页推送形式、登录与 SC 页签；项数固定，全部显示、不折叠，容器不够宽时整条折行；多选时点段切换选中 |
| Filter Trigger | 筛选触发器 | `.filter-trigger` | 与分段组同底、同线、同高、同圆角；里面排已选项，放不下的收成 `+N`；展开时描边转主题色、箭头翻转。点开是 Filter Panel |
| Filter Panel | 筛选面板 | `filterPanel()`，`.filter-panel` | 分组多选，组内取并集、组间取交集；条目横排、排满换行；底部「已选 N 项 / 清空 / 完成」 |
| Radio Group | 单选组 | `createRadioGroup()` / `.setting-row.is-radio-parent` | 父行是不带箭头的浅色底表头，下挂全部选项；默认皮肤在选中行末出主题色对号，其余皮肤出圆点。`Radio Row` 是它的子行。详见 §5 |
| Stepper | 步进器 | `createStepper()` / `.stepper stepper-input` | 唯一出口：负步进按钮 + 带单位的可填值输入框 + 正步进按钮；`precision` 定小数位与输入步长，值与按钮都夹在 min..max；设置页「滚轮调音量步进」、直播间「延迟播放」与「同屏播放」的时间偏移共用 |
| Picker Row | 选项行 | `.select-btn.small.chat-setting-select` | 点开是 Choice Menu |

## 7. 弹层 Overlay

| 英文名 | 中文叫法 | 代码定位 | 说明 |
| --- | --- | --- | --- |
| Modal | 通用弹窗 | `openModal()`，`.modal-overlay` / `.modal` | 标题 + 副标题 + 内容 + 动作区 |
| Modal Head | 弹窗头部 | `.modal-head` | 含右上关闭按钮 |
| Modal Body | 弹窗内容 | `.modal-body` | |
| Modal Actions | 弹窗动作区 | `.modal-actions` | 右侧对齐，主按钮最右 |
| Confirm Dialog | 二次确认 | `confirmDialog()` | 宽 400；`danger` 时确认按钮填红 |
| Prompt Dialog | 输入弹窗 | `promptDialog()` | 带单行输入框，自动聚焦 |
| Menu | 悬浮菜单 | `openMenu()`，`.menu` / `.menu-item` / `.menu-sep` | 按锚点元素或 `{ x, y }` 坐标定位，超出视口会翻转 |
| Card Menu | 卡片菜单 | `bindCardMenu()`，`ui/components/card-menu.js` | 桌面右键贴光标、触屏长按与键盘菜单键贴卡片下方；项为打开直播间 ｜ 关注 ｜ 不看主播 ｜ 不看分区 |
| Choice Menu | 选择菜单 | `openMenu()` + `active` | 当前项打勾，用于清晰度、线路、字体等 |
| Font Picker | 字体选择器 | `openFontPicker()`，`.font-picker` | 搜索 + 列表预览 |
| Block Keywords Dialog | 关键词屏蔽弹窗 | `openBlockKeywordsDialog()` | 增删关键词列表 |
| Tag Picker | 标签选择弹窗 | Follow Screen 内 | 勾选标签 |
| Login Dialog | 登录弹窗 | `web/js/pages/settings/account-login.js` | 扫码 / 内嵌登录窗口 / Cookie 三种方式，按平台可用性提供（扫码仅哔哩哔哩与斗鱼） |
| Room Info Dialog | 房间信息弹窗 | `web/js/room/menus.js` `showRoomInfo` | 信息表 |
| Playback Stats Dialog | 播放统计弹窗 | `web/js/room/stats-panel.js` `showPlaybackStats` | 每秒刷新 |
| Danmaku Perf Float | 弹幕性能浮层 | `web/js/room/stats-panel.js` `showDanmakuStats`；`.perf-float` | 可拖动、可关闭，不遮遮罩层 |
| Disclaimer Dialog | 免责声明弹窗 | `web/js/app/disclaimer.js` | 首次启动，一次性 |
| Color Picker Dialog | 自定义主题色 | `web/js/pages/settings/rows.js`（`promptDialog`） | 外观分区里的自定义色块打开 |

**层级规则**：Modal 之上再开 Menu 时，Menu 挂进最上层 Modal（`menuRoot()`），否则会被遮罩压住。
`dismissOverlays()` 一次性关掉当前所有弹层，返回键与页面切换都走它。

## 8. 直播间层 Room Layer

### 8.1 舞台 Stage

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Stage | 舞台 | `.stage` / `#stage` |
| Danmaku Layer | 弹幕层 | `.danmaku-layer`（canvas 或 DOM 后端） |
| SC Float Layer | SC 浮层 | `.superchat-float-layer` / `.superchat-float-card`（横屏浮在画面左下角；`.superchat-float-head` / `.superchat-float-text` / `.superchat-caret`） |
| SC Chat Layer | 竖屏 SC 浮层 | `.sc-chat-layer`（`#sc-chat-layer`）：竖屏浮在聊天区顶部、压在聊天文字上层，随聊天页滑入滑出；新到一条展开成 `.sc-strip`（`.sc-strip-name` / `.sc-strip-text` / `.sc-strip-price` / `.sc-strip-close`），其余折叠成 `.sc-chips` 里的 `.sc-chip`；点开弹出 `.sc-sheet-mask` + `.sc-sheet`（`.sc-sheet-head` / `.sc-sheet-who` / `.sc-sheet-price` / `.sc-sheet-close` / `.sc-sheet-body` / `.sc-sheet-foot` / `.sc-sheet-dismiss`） |
| Stage Hint | 舞台提示 | `.stage-hint`（读取房间、错误、重连） |
| Gesture Dim | 手势遮罩 | `.gesture-dim`（拖动亮度/音量时的压暗） |
| Gesture HUD | 手势读数 | `.gesture-hud` |
| Audio-only Badge | 纯音频标记 | `#audio-only-badge`，点一下恢复画面 |
| PiP Close | 小窗关闭 | `#pip-close` |
| Secondary Player | 第二路画面 | `#player-b`（同屏播放时的 B 路） |

### 8.2 房间头部

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Room Topbar | 房间头部 | `.room-topbar`：返回 + 标题 + 关注/分享/更多 |
| Room Heading | 房间标题区 | `.room-heading`（标题 + 副信息） |
| Follow Button | 关注按钮 | `#room-follow` 打开关注列表（全屏时居中弹窗）；`#chat-follow` 关注 / 取关当前主播 |
| Share Button | 分享按钮 | `#room-share`（复制直播间链接） |
| More Button | 更多按钮 | `#room-more`，打开 Menu |

### 8.3 播放控制

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Player Controls | 控制条 | `.player-controls` |
| Controls Left / Mid / Right | 控制条三段 | `.pc-left` / `.pc-mid` / `.pc-right` |
| Refresh Button | 刷新直播流 | `#ctrl-refresh`（控制条最左） |
| Volume Pop | 音量浮层 | `.volume-pop`（桌面 hover、移动端按钮上方） |
| Player Clock | 时间 | `#player-clock` |
| Quality Button | 清晰度 | `#ctrl-quality` → Choice Menu |
| Line Button | 线路 | `#ctrl-line` → Choice Menu |
| Danmaku Toggle | 弹幕开关 | `#ctrl-danmaku` |
| Settings Button | 房间设置入口 | `#ctrl-settings` → Menu |
| PiP Button | 画中画 | `#ctrl-pip` |
| Fullscreen Button | 全屏 | `#ctrl-fullscreen` |

### 8.4 聊天区 Chat Panel

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Chat Panel | 聊天区 | `.room-chat` |
| Chat Resizer | 拖宽手柄 | `.chat-resizer`（桌面） |
| Chat Head | 聊天区头部 | `.chat-head`（头像、名称、统计、收起） |
| Chat Stats | 房间统计 | `.chat-head-stats`（贵宾、钻粉） |
| Chat Tabs | 聊天区标签 | `.chat-tabs` 内的 `.nav-tab`：聊天 / SC / 关注 / 设置 |
| Chat Status Bar | 弹幕连接状态 | `.chat-status`（`#chat-status`，`is-connecting` / `is-connected` / `is-failed` / `is-unsupported`）：绝对定位浮在消息列表上方，不挤动消息，切到其他页签时隐藏 |
| Chat List | 消息列表 | `.chat-list` |
| Chat Pane | 消息内容层 | `.chat-pane`（翻页时只平移这一层） |
| Chat Row | 单条消息 | 用户名 + 内容 + 时间 |
| Self Chat Row | 自己的消息 | 本地弹幕在聊天区的行，用户名 `.is-self` 取主题色，正文默认色 |
| Composer | 弹幕输入条 | `.chat-composer` / `.chat-input` / `.chat-send`；平台发送与本地弹幕共用，占位文案区分两者 |
| Composer Note | 输入条提示行 | `.chat-composer-note`（`#chat-composer-note`）；只在平台发送时显示，说明弹幕会发到平台 |
| Local Danmaku Switch | 本地弹幕开关 | 两处：Settings → 弹幕与聊天区设置的「本地弹幕」行、Room Settings Pane 的 `#cs-local`；每次打开先弹确认框 |
| Local Danmaku | 本地弹幕 | 只进本机弹幕层与聊天区、不发往平台的弹幕；弹幕层里带主题色方框，聊天区记为 `我：` |
| To Bottom | 回到底部 | `#chat-to-bottom` |
| Chat Expand | 展开聊天区 | `#chat-expand`（收起后的浮起按钮） |
| SC Pane | SC 面板 | `.superchat-view-nav` 下的分段组（正在显示 / 历史）；正在显示是 `.superchat-card`，历史是 `.superchat-history-item` |
| SC Card | SC 卡片 | `.superchat-card-head` / `.superchat-price` / `.superchat-card-text` / `.superchat-card-close` |
| SC History Row | SC 归档行 | `.superchat-history-item` / `.superchat-history-time` / `.superchat-history-main` / `.superchat-history-text` |
| Follow Info Pane | 关注信息面板 | `web/js/room/chat/follow.js`；工具条 `.chat-follow-toolbar`（直播数与刷新按钮）吸顶在列表上方 |
| Room Settings Pane | 房间设置面板 | `web/js/room/chat/settings/index.js`；分组与行结构同设置页 |
| Setting Row | 设置行 | `.setting-row`：左侧标题与说明，右侧开关或下拉；面板内沿用同一套 |
| Row Description | 行说明 | `.setting-desc`：标题下方的小字 |

### 8.5 房间弹层与浮层

| 英文名 | 中文叫法 | 实现 |
| --- | --- | --- |
| Room More Menu | 房间「更多」菜单 | `menus.js` 的 `openMenu` |
| Room Settings Menu | 房间设置入口菜单 | `#ctrl-settings` 弹出的菜单（`web/js/room/menus.js`） |
| Room Info Dialog | 房间信息 | `showRoomInfo` |
| Playback Stats Dialog | 播放统计 | `showPlaybackStats` |
| Danmaku Perf Float | 弹幕性能浮层 | `web/js/room/stats-panel.js`，可拖动 |
| Dual Panel | 同屏播放面板 | `room/dual/panel.js` 的 `.dual-panel`（`.dual-source`、`.dual-card`、`.dual-card-row`、`.dual-card-label`、`.dual-card-hint`、`.dual-volume`、`.dual-close`） |
| Delay Panel | 延迟播放面板 | `room/delay.js` 的 `.dual-panel` 变体（`.dual-card-value`、`.dual-card-control`、`.dual-card-actions`） |
| Danmaku Source Menu | 弹幕来源菜单 | `room/danmaku-source.js` |

## 9. 设置页分区 Settings Section

`routeParams.section` 的取值，也是 `SETTINGS_GROUPS` 的 key。

| key | 英文名 | 中文叫法 | 分组 |
| --- | --- | --- | --- |
| `appearance` | Appearance Section | 外观设置 | 通用 |
| `home` | Home Section | 主页设置 | 通用 |
| `playback` | Playback Section | 播放与直播 | 直播 |
| `danmaku` | Danmaku Section | 弹幕与聊天区设置 | 直播 |
| `follow` | Follow Section | 关注设置 | 直播 |
| `link` | Link Section | 链接解析 | 直播 |
| `history` | History Section | 观看记录 | 数据 |
| `blocked` | Blocked Section | 屏蔽设置 | 数据 |
| `account` | Account Section | 账号管理 | 数据 |
| `sync` | Sync Section | 数据同步 | 数据 |
| `other` | Other Section | 其他设置 | 应用 |
| `about` | About Section | 关于 Starveil | 应用 |
| `licenses` | Licenses Section | 许可与致谢 | 挂在 `about` 下 |
| `disclaimer` | Disclaimer Section | 免责声明 | 挂在 `about` 下 |

> 宽屏是两栏（Side Nav + Section Pane），窄屏是单栏列表点进去（整页换成该分区）。
> 分区不是独立路由，仍在 `settings` 下，所以 `SECTION_PARENT` 决定返回去哪。

## 10. 同步页 Sync

| 英文名 | 中文叫法 | 代码定位 |
| --- | --- | --- |
| Sync Form | 同步表单 | `.sync-form` |
| Content Toggle List | 内容开关列表 | `.sync-toggles`：内嵌 Switch Row，宽屏两列、窄屏一列 |
| Scope Note | 范围提示 | `.pill-note` / `.warn`：这次会带走什么、跳过什么 |
| WebDAV Field | WebDAV 配置 | `.sync-field`（地址 / 账号 / 口令 / 测试） |
| Backup Actions | 备份动作 | 导出整包、导入整包 |
| LAN Section | 局域网同步 | `.lan-self` / `.lan-peers` / `.lan-manual` |
| Push Mode | 推送形式 | `.lan-mode` + `.lan-mode-hint`：合并 / 覆盖 |
| Self Card | 本机卡片 | `.lan-self-line`（本机地址与开关） |
| Peer Card | 对端卡片 | `.lan-peer-*`（发现到的设备与推送按钮） |
| Manual Join | 手动连接 | `.lan-manual`（输入对端地址） |
| LAN Empty | 无设备提示 | `.lan-empty` |

七个内容开关（顺序即界面顺序）：

| 开关 | 设置键 | 带走什么 |
| --- | --- | --- |
| Sync Follows & Bookmarks | `sync.includeFollows` | 关注列表 + 分类书签（同一个开关） |
| Sync History & Stats | `sync.includeHistory` | 观看记录与统计 |
| Sync Danmaku Display | `sync.includeDanmaku` | 弹幕显示设置 |
| Sync Shielded Words | `sync.includeShield` | 屏蔽词 |
| Sync Blocked Streamers | `sync.includeBlocked` | 屏蔽主播与分区名单 |
| Sync Skin & Appearance | `sync.includeAppearance` | 皮肤与高级外观 |
| Sync Login (Cookie) | `sync.includeAccounts` | 各平台登录信息 |

## 11. 旧叫法对照

| 旧叫法 | 现在叫什么 | 说明 |
| --- | --- | --- |
| 分区视频流 | Category Rooms Screen（分区直播） | 「视频流」指的是 stream，这里是直播间列表 |
| 常看 | Bookmarks（书签） | 功能与文案都已改，别再混用 |
| 收藏按钮（卡片右上角） | Block Button（屏蔽按钮） | 语义从「收藏关注」改成「屏蔽」 |
| 弹幕设置浮层 | Room Settings Pane（房间设置面板） | 是聊天区里的一个 tab，不是浮层 |
| 分享弹窗 | Share Button | 实际是复制链接 + Toast，没有弹窗 |
| 顶部导航 | Topbar（顶栏） / Rail（侧栏） | 两者不是一回事，按位置分开叫 |
| 我的 | Settings Screen | 路由是 `settings`；「我的」只是 Rail 上那一项的名字 |

## 12. 代码定位速查

| 想改什么 | 去哪 |
| --- | --- |
| 外壳结构与顶栏 | `web/index.html`、`web/js/app/chrome/`、`web/css/styles.css` |
| 页面路由与切换 | `web/js/app/entries.js`（`PAGES`）、`web/js/app/router.js` |
| 页面释放与缓存 | `web/js/app/pager.js` |
| 设置、外观、关注、观看记录、统计、搜索历史 | `web/js/data/store/`（`settings.js` / `theme.js` / `follow.js` / `history.js` / `stats.js` / `search.js`，`index.js` 聚合） |
| 分页直播列表（首页 / 分区） | `web/js/cards/room-feed.js`（`createRoomFeed()`） |
| 防抖 | `web/js/core/debounce.js`（`debounce()`，带 `cancel()` / `flush()`） |
| 卡片、弹窗、提示、空态、菜单 | `web/js/ui/components/`（`text` / `button` / `media` / `cards` / `card-menu` / `feedback` / `overlay` / `file`，`index.js` 汇总） |
| 屏蔽名单读写 | `web/js/cards/blocked.js` |
| 设置页版式与分组 | `web/js/pages/settings.js`（列表 / 两栏 / 单栏）、`web/js/pages/settings/sections/`（每分区一份行配置）、`web/js/pages/settings/rows.js`（行控件） |
| 开关行 / 单选组 / 动作行 | `web/js/pages/settings/shared.js`（`createSwitchRow()` / `createRadioGroup()` / `createRadioRow()` / `createActionRow()`） |
| 账号登录弹窗 | `web/js/pages/settings/account-login.js` |
| 同步包与同步页 | `web/js/sync/bundle/`（`pack` 打包与清单 / `unpack` 导入）、`web/js/sync/ui.js`（装配），`self` / `backup` / `content` / `lan` / `webdav` / `notes` 各一节 |
| 观看报告 | `web/js/pages/report.js`、`web/js/report/`（`period` 期间与推出规则 / `render` 内容 / `notices` 上线提示 / `service` 可用期查询）、`src-tauri/src/report.rs` |
| 统一提示条 | `web/js/ui/components/notice.js`、`web/css/styles.css`「提示」区 |
| 直播间骨架 | `web/js/room/frame.js` |
| 弹幕渲染路径 | `web/js/danmaku/runtime.js`（DOM / Worker / 主线程画布与回退） |
| 代码取名约定 | [code-naming.md](code-naming.md) |
| 直播间各面板 | `web/js/room/`：`frame` / `playback/` / `chat/` / `chat-tabs` / `chat-window` / `sc` / `menus` / `stats-panel` / `dual/` / `delay` / `danmaku` / `danmaku-source` 等 |
| 皮肤变量 | `web/skins/<id>/skin.css`、`web/skins/base.css` |
| 组件吃哪些变量 | [skin-components.md](skin-components.md) |
