# 代码取名

> 改函数名、变量名、类名之前先看这里。目标是**看名字就知道它返回什么、动什么**，
> 不需要跟到实现里确认。

## 1. 函数

| 前缀 / 后缀 | 用来做什么 | 例子 |
| --- | --- | --- |
| `create*` | 造一个 DOM 元素或组件对象并返回 | `createRoomCard()`、`createSwitchRow()`、`createStepper()`、`createEmptyState()` |
| `*Html` | 返回 HTML 字符串，调用方拼进模板 | `buttonHtml()`、`avatarHtml()`、`platformChipHtml()`、`platformIconHtml()` |
| `render*` | 往容器里铺一整页内容 | `renderHome()`、`renderSettings()`、`renderChatFollow()` |
| `init*` | 绑定事件与初始状态，只在装配时调一次 | `initChrome()`、`initTooltips()` |
| `register*` | 把函数挂到直播间的共享门面 `S` 上 | `registerScreen(S)`、`registerStatsPanels(S)` |
| `mount*` / `open*` | 挂载或打开一个浮层、面板、页面 | `openModal()`、`openMenu()`、`openSection()` |
| `show*` | 一次性反馈，自己会消失 | `showToast()`、`showRoomInfo()` |
| `set*` / `toggle*` / `apply*` | 改状态，可能落盘或重绘 | `setSetting()`、`toggleFollow()`、`applyTheme()` |
| `load*` / `save*` | 只读写本机存储 | `loadFollow()`、`saveSettings()` |
| `is*` / `has*` / `*Of` | 纯查询，无副作用 | `isFollowing()`、`hasBackend()`、`followStatusOf()` |

- **一个函数只做一件事**：既造元素又绑事件时，返回 `{ el, update, destroy }` 这类对象，别返回裸元素再让调用方去猜。
- **不要用名词当动词函数名**：统一用 `showToast()`、`buttonHtml()` 这类动词或产出结果命名。

## 2. 变量

- 缩写只留全项目通用的：`el`（元素）、`ctx`（页面上下文）、`S`（直播间门面）、`$`（查询单个元素）、
  `api`（后端调用）、`cfg`（配置对象）。其他一律写全。
- 布尔用 `is` / `has` / `can` / `should` 开头：`isFullscreen`、`hasMore`、`canOffscreen`。
- 集合用复数：`items`、`sessions`、`rows`。
- 弹幕引擎热路径里的 `w` / `h` / `v` / `dt` / `W` 属于性能约定，不改名，含义写进 `docs/danmaku-engine.md`。

## 3. 常量

- 全大写加下划线，`web/js/danmaku/config.js`、`data/store/settings.js` 等配置模块集中放。
- 只在一处使用的数字留在函数里并写注释，不要为了「可调」抽成常量。

## 4. CSS 类名

- 前缀按域：`room-` / `chat-` / `follow-` / `superchat-` / `settings-` / `sync-` / `nav-` / `modal-`。
- 状态类统一 `is-` 前缀：`is-fullscreen`、`is-dragging`、`is-broken`、`is-open`。
- 一个类的名字要能单独看懂：SC 浮层与 SC 页签卡片用 `superchat-`（`.superchat-float-card` / `.superchat-card`），竖屏 SC 浮层与底部小卡用 `sc-`（`.sc-chat-layer` / `.sc-strip` / `.sc-chip` / `.sc-chips` / `.sc-sheet*`）；`sc` 同时是变量前缀（`--sc-bg`）与模块名。
- **悬停样式一律写在 `@media (hover: hover)` 里**，触屏按 `@media (hover: none)` 补 `:active`。
  悬停选择器不要和 `:focus-visible`、`.active` 写在同一个选择器列表里，否则触屏上会连焦点态一起关掉。

## 5. 注释

- 注释写「为什么」和约束条件，不写「这里在做什么」——名字已经说了。
- 平台相关的坑（限流塞在 200 里、按身份降码率）必须在代码旁留一句，别只写在文档里。

## 6. 拆文件

- **按职责拆，不按行数拆**：一个文件变大不是拆的理由，一件事被拆成两半才是。
  判断标准是「这段代码改动的理由是否与同文件其它部分不同」——配置换算、成条、调度、绘制、
  统计各有各的改动理由，才各成一份；同一个改动理由下的三五行不要单开文件。
- 只服务于一个调用点的碎片模块要并回去（例：播放计时并入 `room/playback/index.js`）；
  反过来，被两个以上位置共用的纯函数才值得单独成文件。
- 目录的入口统一叫 `index.js`，引用方显式写 `./xxx/index.js`，不靠目录默认解析。
