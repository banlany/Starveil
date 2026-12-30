# 组件清单 · 按组件查变量

想改某个地方的样子，先在这里找到组件，再去皮肤变量表里改对应值。
完整字段、变量总表与设计流程见 [皮肤设计指南](skins.md)。

约定：

- 组件用到的变量由皮肤文件 / `base.css` 提供，`node tools/check-skin.mjs` 核对闭环，缺一项就报错；
- 标「布局」的量是尺寸与定位，跟容器宽度/平台/安全区有关，**不属于皮肤**；
- 标「运行时」的是 JS 写进去的（比如按用户名算的色相），皮肤里不要定义。

## 一、外壳

| 组件 | 选择器 | 变量 |
| --- | --- | --- |
| 标题栏 | `.titlebar` | `--titlebar-bg` `--titlebar-fg` `--titlebar-line`；高度 `--titlebar-height`（布局） |
| 窗口按钮 | `.titlebar-btn` | `--titlebar-btn` `--titlebar-btn-hover` `--titlebar-btn-active` `--icon-stroke-thin` |
| 关闭按钮 | `.titlebar-close` | `--window-close-hover` `--window-close-active` `--window-close-fg` |
| 红绿灯（macOS 形态） | `html[data-titlebar="traffic"] .titlebar-btn` | `--traffic-size` `--traffic-gap` `--traffic-close` `--traffic-min` `--traffic-max` `--traffic-edge` `--traffic-glyph` `--traffic-glyph-size` `--traffic-glyph-stroke`；形态由 registry 的 `titlebar: 'traffic'` 打开 |
| 悬停提示 | `.app-tip` | `--tip-bg` `--tip-fg` `--tip-border` `--tip-shadow` `--tip-radius` `--tip-pad-x` `--tip-pad-y` `--tip-font` `--tip-max-w` |
| 侧栏 | `.rail` `.rail-btn` | `--bg-elev` `--wash-1` `--wash-2` `--fg-muted` `--accent`（选中态）；宽度 `--rail-width`（布局） |
| 顶栏 | `.topbar` | `--bg` `--line`；高度 `--topbar-height`（布局） |
| 导航标签 | `.nav-tab` | `--nav-pad-x` `--nav-font` `--nav-gap` `--muted`（未选中）`--fg`（选中）；直播间聊天栏用 `.chat-tabs .nav-tab` 覆盖为等分紧凑档 |
| 标签下的色条 | `.tab-underline` | `--nav-underline-h` `--nav-underline-bg` `--nav-underline-radius` `--nav-slide-dur`；由 `ui/controls/` 的 `createNavUnderline()` 定位 |
| 平台图标 | `.platform-img` | `--platform-logo-radius` `--img-placeholder` |
| 统一提示条 | `.notice-bar` `.notice-icon` `.notice-action` `.notice-close` | `--card-bg` `--card-border` `--card-radius` `--card-shadow` `--accent`（report / feature / info）`--success`（success）`--warning`（warning）`--accent-on` `--accent-strong` `--btn-small-h` `--btn-small-pad-x` `--btn-small-radius` `--btn-small-font` `--radius-sm` `--wash-2` `--fg` `--muted` |
| 滚动条 | `scrollbar-color`（`::-webkit-scrollbar` 不写，否则退回占位滚动条） | `--scrollbar-thumb` |

## 二、按钮与表单控件

| 组件 | 选择器 | 变量 |
| --- | --- | --- |
| 按钮（功能） | `.btn` | `--btn-h` `--btn-pad-x` `--btn-radius` `--btn-font` `--btn-weight` `--btn-line`；底色 `--surface-2`，hover `--surface-3`，按下 `brightness(0.92)` + `scale(0.98)`。触发后台动作、界面本身不变。 |
| 按钮（导航） | `.btn.nav` | 同 `.btn`，去掉 `--btn-line` 描边；进页面、切界面、开浮层、弹窗取消用 |
| 主按钮 | `.btn.primary` | `--accent` `--accent-on` `--btn-on-weight` `--btn-line`（描边取 `accent-on` 24%） |
| 次按钮 / 危险 | `.btn.ghost` `.btn.danger` | `--muted` `--surface-2` `--surface-3`（按下）；`--danger-soft` `--danger` `--danger-line` |
| 小按钮 | `.btn.small` | `--btn-small-h` `--btn-small-pad-x` `--btn-small-font` `--btn-small-radius` |
| 图标按钮 | `.icon-btn`（`.sm` / `.xs` 两档） | `--radius-md` `--muted` `--surface-2`；选中 `--accent` `--accent-soft`；导航用途，不描边 |
| **分段筛选** | `.seg` `.seg-item`，与 `.filter-trigger` 同族 | `--seg-bg` `--seg-line` `--seg-pad` `--seg-gap` `--seg-radius` `--seg-h` `--seg-pad-x` `--seg-font`；hover `--seg-hover-bg`；选中 `--seg-on-bg` `--seg-on-fg`；紧凑档 `--seg-small-*` |
| 静态角标 | `.tag` | `--tag-h` `--tag-pad-x` `--tag-radius` `--tag-font` `--tag-bg` `--tag-fg` |
| 输入框 | `.input` `textarea` | `--bg-elev` `--line-strong` `--fg` `--radius-md`；聚焦 `--accent`；占位 `--dim` |
| **开关** | `.switch` | `--switch-w` `--switch-h` `--switch-pad` `--switch-knob-size` `--switch-travel` `--switch-radius` `--switch-knob-radius` `--switch-off` `--switch-on` `--switch-knob` `--switch-knob-off` `--switch-knob-shadow` `--switch-dur` `--switch-ease` |
| **单选点** | `.radio` | `--radio-size` `--radio-ring` `--radio-radius` `--radio-dot` `--radio-dot-radius` `--radio-line` `--radio-line-on` `--radio-dot-fill` |
| **主题色色板** | `.swatch` | `--swatch-size` `--swatch-radius` `--swatch-ring` `--swatch-check-w` `--swatch-check-h` `--swatch-check-stroke` `--swatch-check-on` |
| 自绘下拉按钮 | `.select-btn`（`.small` 为行内紧凑档） | `--radius-sm` `--btn-small-*` `--muted` `--surface-2`；不描边 |
| 行内动作按钮 | `.row-action` | `--radius-sm` `--dim` `--surface-2` `--surface-3` `--btn-line`；仅 `external` / `run` 两种设置行 |
| 步进器 | `.stepper` `.stepper-btn` `.stepper-field` `.stepper-unit` | `--surface-2` `--surface-3` `--btn-line` `--bg-elev` `--radius-sm` |
| 单项重置 | `.override-reset` | `--radius-pill` `--muted` `--wash-2` `--btn-line` |
| 下拉菜单 | `.menu` `.menu-item` | `--surface-menu` `--line-strong` `--shadow-2` `--panel-blur` `--radius` `--radius-sm`；选中 `--accent` |
| 弹窗 | `.modal` | `--surface-overlay` `--line-strong` `--radius-lg` `--shadow-3` `--panel-blur`；遮罩 `--scrim` |
| 提示条 | `.toast` | `--toast-bg` `--toast-fg` `--toast-border` `--shadow-3` `--radius-md` |

开关和单选是**整组尺寸都归皮肤**的：方形开关、细长开关、小圆点单选都只改这几个值，不用碰组件 CSS。

## 三、容器：卡片与列表

这一组决定「一块内容被包成什么样」。同一个 `.settings-group`，可以是卡片，也可以是一条条列表。

| 组件 | 选择器 | 变量 |
| --- | --- | --- |
| 分组容器 | `.settings-group` | `--card-bg` `--card-border` `--card-radius` `--card-shadow` |
| 设置两栏 | `.settings-side` `.settings-pane` | `--card-*`（左右各一张卡片，各自滚动） |
| 分组里的行 | `.setting-row` | `--row-divider` `--row-pad-x` `--row-pad-y` `--row-min-h` `--row-hover` |
| 工具卡 / 统计卡 | `.tool-card` `.stats-card` | `--card-*` `--card-gap` |
| 信息表 | `.info-table` `.info-table > div` | `--card-*` `--row-divider` |
| 列表行 | `.stats-row` `.anchor-card` `.follow-card` `.chat-follow-card` `.lan-peer` `.superchat-history-item` | `--card-*` `--row-hover` |
| **图卡**（首页/分类/搜索） | `.room-card` | `--card-*`（与列表卡同一形态） |
| 分类图标 | `.category-icon` | `--tile-radius` |
| 显示全部 | `.category-more` | `--card-radius` `--line-strong` `--wash-1` |
| 皮肤色点 | `.skin-dot` | `--skin-dot-size` `--skin-dot-radius` `--skin-dot-ring`；颜色是运行时写入的主题色 |
| 空状态 | `.empty-icon` | `--surface` `--dim` `--radius-xl` |
| 分组间距 | `.settings-group-label` `.settings-group + .settings-group` `.settings-group + .tool-card` `.tool-card + .settings-group` | `--group-gap`（组与组、卡片与卡片）/ `--group-label-bottom`（标题与卡片）|
| 卡片内提示条 | `.tool-card > .pill-note` `#link-result:not(:empty)` `#import-report` `#lan-state` `#dav-state` `#sync-inc-warn` `#sync-inc-note` | 与按钮、表单或结果列表的上间距 |

## 四、页面内容

| 组件 | 选择器 | 变量 |
| --- | --- | --- |
| 封面 | `.cover` `.cover-img` | `--cover-bg-a` `--cover-bg-b` `--cover-scrim` `--radius-sm` |
| 封面加载失败 | `.cover-fallback` | `--cover-fallback-a` `--cover-fallback-b` `--cover-fallback-fg` `--accent-glow` |
| 封面角标 / 屏蔽按钮 | `.live-badge` `.cover-block` | `--cover-chip` `--cover-chip-fg` |
| 头像 | `.avatar` `.avatar-text` | `--avatar-fg` `--avatar-sat` `--avatar-light`；色相 `--avatar-hue`（运行时） |
| 直播中圆点 | `.dot-live` `.chat-follow-dot` | `--success` `--success-soft`（尺寸固定，属几何） |
| 观看报告页 | `.report-*` | `--card-*` `--accent` `--accent-soft` `--accent-strong` `--accent-on` `--fg` `--fg-muted` `--muted` `--dim` `--line` `--surface-2` `--radius-*` `--tag-*` `--btn-small-*` `--font-display`；柱高、列数与间距属布局 |
| 观看记录报告入口 | `.history-report*` | `--card-*` `--accent` `--accent-soft` `--accent-on` `--btn-small-*` `--muted` `--fg` |
| 骨架屏 | `.skeleton` / `.skeleton-veil` | `--surface` `--shimmer` `--bg` `--radius-2xs` |

## 五、直播间

| 组件 | 选择器 | 变量 |
| --- | --- | --- |
| 房间外壳 | `.room-page` | `--room-bg` |
| 顶栏（自动隐藏） | `.room-topbar` | `--media-chip-strong` `--media-chip-strong-hover` `--media-fg` `--media-fg-muted` `--media-text-shadow` |
| 播放控制条 | `.player-controls` | `--media-fade-bottom` `--media-surface` `--media-line` `--media-track` `--media-fg` `--media-fg-muted` |
| 聊天栏 | `.room-chat` `.chat-tabs` | `--room-panel` `--room-line` `--fg` `--fg-muted`；宽度 `--chat-width`（运行时） |
| 聊天标签 | `.chat-tabs .nav-tab` | `--fg-muted` `--fg` `--accent` `--nav-underline-*` |
| 关注工具条 | `.chat-follow-toolbar` | `--room-panel` `--dim`（吸附在列表顶部的独立条） |
| 连接状态条 | `.chat-status` | `--room-float-bg` `--room-float-fg` `--room-float-line` `--room-float-shadow` `--media-blur` `--radius-md`；状态色 `--dim` `--warning` `--success` `--danger` `--danger-soft` `--info` `--fg-subtle` `--wash-1` `--wash-3` `--wash-4` `--tag-radius` |
| 聊天输入 | `.chat-input` | `--wash-2` `--wash-3` `--line-strong` `--fg` `--accent` |
| 设置面板 | `.chat-settings` 内复用 `.settings-group-label` `.settings-group` `.setting-row` | `--card-*` `--room-line` `--radius-xs` `--accent` |
| 自绘下拉 | `.select-btn.small.chat-setting-select` | 复用 `.select-btn.small`，只覆盖宽度；`--muted` `--dim` `--fg` `--row-hover` |
| 音量浮层 | `.volume-pop` | `--media-surface` `--media-line` `--media-shadow` `--media-fg` |
| 同屏 | `.dual-panel` | `--room-line` `--media-surface` `--media-line`；遮罩 `--mask-solid`（布局） |
| 直播间浮层 | `.room-float` | `--room-float-bg` `--room-float-fg` `--room-float-line` `--room-float-shadow` |
| 展开聊天区 | `.chat-expand` | `--media-chip-strong` `--media-chip-strong-hover` `--media-fg` `--radius-md`（压在画面上，与顶栏按钮同组） |

## 六、SC（醒目留言）

| 组件 | 选择器 | 变量 |
| --- | --- | --- |
| 聊天里的 SC 条 | `.chat-line.sc` | `--sc-msg-radius` `--sc-msg-pad-y` `--sc-msg-pad-x` `--sc-border-w` `--sc-line` `--on-sc-strong` `--on-sc-shadow`；底色 `--sc-bg-strong`（运行时，平台档位色下方色） |
| SC 大卡（SC 页签） | `.superchat-card` | `--sc-radius` `--shadow-1` `--on-sc` `--on-sc-strong` `--on-sc-weak` `--on-sc-ring` `--on-sc-hover` `--on-sc-shadow` |
| SC 浮卡（画面上） | `.superchat-float-card` | `--on-sc` `--on-sc-strong` `--on-sc-weak` `--on-sc-ring` `--on-sc-hover` `--on-sc-shadow` `--shadow-2` `--radius-md` |
| 竖屏 SC 浮层与详情面板 | `.sc-chat-layer` `.sc-strip` `.sc-chip` `.sc-chips` `.sc-sheet` | `--sc-line` `--sc-bg` `--sc-bg-strong` `--on-sc` `--on-sc-strong` `--on-sc-ring` `--on-sc-hover` `--on-sc-shadow` `--shadow-1` `--shadow-2` `--radius-md` `--radius-lg` `--scrim` |
| 正在显示 / 历史 | `.superchat-view-nav .seg`（`.seg.small`） | `--seg-*`（紧凑档） |
| 历史条目 | `.superchat-history-item` | `--card-*` `--fg-subtle` `--fg-muted` `--accent` |

`--sc-shade` 是压在平台档位色上的遮罩：深色主题给一层黑（不然浅金浅粉在暗聊天区里像戳了个白洞），
浅色主题给 `transparent`。切换明暗时它由 CSS 直接重算，**不用重绘聊天栏**——
所以组件里不能再写 `html[data-theme="dark"] .chat-line.sc` 这种逐条覆盖。

## 七、媒体层（压在视频上的东西）

顶栏、控制条、音量浮层、小窗、加载提示、SC 浮卡都浮在画面上。默认是白字 + 半透明黑底，
亮画面暗画面都读得出来；但这一组变量全部归皮肤，浅色不透明浮层也一样做得出来，
不需要动组件样式。改的时候记住：**底色和字色必须成对翻**。

压在视频上的控件**不要用 `backdrop-filter`**：合成器每一帧都要把身后的整块视频复制出来
模糊一遍，1920×1080 的全屏下会挤掉出帧时间，画面与弹幕一起掉帧（0.12.1 修过）。需要更实
的底就用 `--media-chip-strong`。

| 变量 | 用途 |
| --- | --- |
| `--media-bg` `--media-surface` `--media-surface-strong` `--media-surface-hover` | 画面上的底，以及卡片悬停时的底色 |
| `--media-chip` `--media-chip-soft` `--media-chip-hover` `--media-chip-active` | 画面上的胶囊（返回、更多、小窗） |
| `--media-chip-strong` `--media-chip-strong-hover` | 直接压在视频上、不带毛玻璃的胶囊（顶栏按钮、展开聊天区） |
| `--media-fg` `--media-fg-muted` `--media-fg-dim` `--media-fg-faint` | 画面上的四级文字 |
| `--media-line` `--media-line-strong` | 画面上的描边 |
| `--media-topbar-bg` | 顶栏整条的底色（默认透明，只留胶囊） |
| `--media-bar-line` | 顶栏底边、控制条顶边的一道分隔线（inset 阴影，不占高度） |
| `--media-accent` `--media-on-accent` | 画面上的高亮色，以及实心按钮上的字色 |
| `--media-shadow` `--media-text-shadow` `--media-halo` | 投影与文字描影 |
| `--media-track` | 画面上滑条的轨道 |
| `--media-fade-top` `--media-fade-bottom` `--media-fade-side` | 上下/侧边的渐隐（填纯色即硬边条） |
| `--media-blur` | 聊天栏「回到底部」胶囊的毛玻璃（压在视频上的控件不用） |

SC 浮卡的文字不走 `--media-*`：卡片底色是平台档位色，字色由 `--on-sc` / `--on-sc-strong` /
`--on-sc-weak` 这一组定，同样是皮肤变量。

## 八、图标

| 变量 | 作用 |
| --- | --- |
| `--icon-stroke` | 线宽（默认 1.75） |
| `--icon-stroke-thin` | 窗口按钮那 10×10 的小图标线宽 |
| `--icon-cap` `--icon-join` | 线端与拐角（`round` / `square` / `butt`） |

图形本身也能整套换：`js/theme/icons-<id>.js` 导出 `ICON_PATHS`，只写要覆盖的名字，
并在 `registry.js` 里给这套皮肤标 `icons: true`。切皮肤时会就地重画已渲染的图标
（侧栏、标题栏这些外壳不会跟着页面重渲染，靠的是这个就地重画）。

会用到 `--icon-stroke` 的地方：侧栏四项（首页 / 关注 / 分类 / 设置）、页面标题的返回、
列表行与设置行的箭头、控制条的播放/音量/弹幕/小窗/全屏、画面上的更多/分享/关注、
聊天栏标签页、`pages/settings/` 里各分组的小图标。**换图形只改 `ICON_PATHS`，不要动这些组件。**

可以覆盖的名字以 `web/js/ui/icons.js` 的 `PATHS` 为准（`home` `follow` `followFilled` `category`
`categoryFilled` `settings` `search` `back` `chevron` `refresh` `play` `volume` `fullscreen` `screen`
`danmaku` `more` `share` `link` `copy` `send` `star` `tag` `close` `check` `history`
`account` `sync` `moon` `sun` `contrast` `download` `upload` `external` `run` `shield` `info` `live`…）。
写了不存在的名字不会生效，`check-skin` 会直接报错。

苹果皮肤的 `js/theme/icons-apple.js` 是一份现成例子：关注是心形而不是四角星、
返回只留一条 chevron、更多是横排三点、分享是「方块 + 上箭头」、设置齿轮改成平齿。

## 九、字体与动效

| 变量 | 作用 |
| --- | --- |
| `--font` `--font-display` `--font-mono` | 正文 / 标题与数字 / 等宽；`--font-display` 接 `var(--font-user, …)` 才响应界面字体 |
| `--dur-fast` `--dur-base` `--dur-slow` | 三档时长（0.14s / 0.2s / 0.28s，由 `base.css` 乘 `--dur-scale` 与 `--motion-scale` 派生） |
| `--ease` | 统一缓动 |

界面字体与动效档位的完整链路见 [皮肤设计指南 §8 / §9](skins.md)。

## 十、悬停提示

所有 `title` 都被 `js/tooltip.js` 接管：悬停 420ms 后在元素下方画一个 `.app-tip` 气泡，
原生那个系统白框不会再出现。气泡的配色就是上面外壳表里的 `--tip-*`，所以换皮肤时
它会跟着一起变（浅色皮肤给白底细边，深色皮肤给深色气泡）。

写新按钮时照旧写 `title="…"` 即可，不需要额外属性；纯图标按钮如果原本靠 title 当可读名字，
接管时会自动补一个 `aria-label`。

## 附：几个现成的「形态配方」

### 1. 设置页从卡片改成系统设置那样的列表

```css
--card-bg: transparent;
--card-border: none;
--card-radius: 0;
--card-shadow: none;
--card-gap: 0;
--row-divider: 1px solid var(--line);
--row-hover: var(--wash-1);
```

分组自动变成「一条分隔线接一条」，`.tool-card` / `.stats-card` / `.info-table` 一起跟着变。

### 2. 分段筛选做两种流派

```css
/* iOS 式：灰底胶囊容器，选中段是淡色滑块 */
--seg-bg: var(--wash-2);
--seg-line: 1px solid transparent;
--seg-radius: var(--radius-pill);
--seg-on-bg: color-mix(in srgb, var(--accent) 14%, var(--surface));

/* 工具式：淡底 + 细描边，滑块用淡主题色 */
--seg-bg: var(--wash-1);
--seg-line: 1px solid var(--line);
--seg-radius: var(--radius-2xs);
--seg-on-bg: color-mix(in srgb, var(--accent) 20%, var(--surface));
```

段本身不描边，选中只靠底色抬起；容器已有底和描边，段再加描边会变回一排独立胶囊。
圆角取与 `--btn-radius` 同档：默认皮肤用 `var(--radius-md)`，苹果皮肤按钮本身是胶囊所以用 pill，
OLED 影院与按钮一起取 `var(--radius-2xs)`。滑块半径由 CSS 收掉一层 `--seg-pad` 与外框同心。
关注页标签与取值、观看记录的「记录 / 统计」与周月年、同步页推送形式、登录与 SC 页签都吃这一套。

### 3. 图卡跟着卡片走

首页、分类、搜索的直播卡直接吃 `--card-*`，与关注、书签、我的页的卡片同一形态：
换皮肤改卡片，图卡一起改。分类页的小图标另由 `--tile-radius` 控制，
`--tile-radius: 0` 就是方角图标。

### 4. 方正、密集的「工具软件」形态

```css
--radius-2xs: 1px;  --radius-xs: 2px;   --radius-sm: 2px;
--radius-md: 2px;   --radius: 3px;      --radius-lg: 4px;
--radius-xl: 6px;   --radius-pill: 4px;
--btn-h: 30px;      --btn-radius: 2px;
--switch-radius: 4px;  --switch-knob-radius: 2px;
--radio-radius: 3px;   --radio-dot-radius: 1px;
--nav-underline-radius: 0;
--icon-cap: butt;   --icon-join: miter;   --icon-stroke: 1.6;
```

### 5. 大圆角、松软的形态

```css
--radius-md: 14px;  --radius: 18px;  --radius-lg: 24px;
--btn-h: 40px;      --btn-radius: var(--radius-pill);
--switch-w: 52px;   --switch-h: 30px;   --switch-knob-size: 24px;
--radio-size: 24px; --radio-dot: 12px;
--card-gap: 18px;   --row-pad-y: 15px;  --row-min-h: 68px;
```

### 6. 触屏 / 平板（更大点击区）

```css
--btn-h: 42px;  --btn-small-h: 36px;
--row-min-h: 72px;
--seg-h: 34px;  --seg-font: 13px;
--nav-font: 16px;
```

### 7. 白色不透明浮层（瑞士风那类）

把媒体层整组翻成白底黑字：顶栏与控制条换成纯色条 + 一道实线，
胶囊去掉毛玻璃，文字阴影关掉。浅底配浅色主题色会看不清，所以 `--media-accent`
单独换成能在白底上读的颜色（这里用红），实心按钮上的字反过来给白色。

```css
--media-topbar-bg: #ffffff;
--media-fade-top: #ffffff;
--media-fade-bottom: #ffffff;
--media-bar-line: #111111;
--media-surface: #ffffff;
--media-surface-strong: #ffffff;
--media-surface-hover: #f0f0f0;
--media-chip: #f2f2f2;
--media-chip-soft: #ececec;
--media-chip-hover: #e2e2e2;
--media-chip-active: #111111;
--media-fg: #111111;
--media-fg-muted: #444444;
--media-fg-dim: #777777;
--media-fg-faint: #aaaaaa;
--media-line: #111111;
--media-line-strong: #111111;
--media-track: #d4d4d4;
--media-halo: transparent;
--media-shadow: none;
--media-text-shadow: none;
--media-blur: none;
--media-accent: #e4002b;
--media-on-accent: #ffffff;
```

改完跑一次：

```
node tools/check-skin.mjs
```
