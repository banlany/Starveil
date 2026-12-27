# 弹幕引擎

弹幕的轨道调度、位图光栅化与绘制由本项目实现。`web/js/danmaku/index.js` 是对外入口，转出
`createDanmakuLayer` 与设置页共用的档位表。`web/js/room/mount.js` 只调用 `send()`、`update()`、`setEnabled()`、
`clear()`、`destroy()`。

## 1. 模块

| 文件 | 职责 |
| --- | --- |
| `danmaku/index.js` | 主线程：画布、尺寸、指针、表情加载、帧驱动、Worker 生命周期 |
| `danmaku/runtime.js` | 渲染路径选择：DOM 合成 / 离屏画布 Worker / 主线程画布，含启动、回退与配置下发 |
| `danmaku/worker.js` | 渲染线程：串行消息分发、后端选择、主线程停顿时自行补帧 |
| `danmaku/clock.js` | 帧时钟：墙钟换算连续帧时钟、单帧推进钳制 |
| `danmaku/images.js` | 表情图缓存：主线程加载位图并转交渲染线程 |
| `danmaku/engine/index.js` | 引擎入口：tick / render 编排与对外 API（无 DOM） |
| `danmaku/engine/items.js` | 成条：样式与尺寸快照、表情分段、位图准备、重复合并计数 |
| `danmaku/engine/layout.js` | 设置 → 轨道高、显示区域、轨道间距、位图/画布像素比 |
| `danmaku/engine/stats.js` | 出帧节拍与统计快照 |
| `danmaku/scheduler/index.js` | 调度入口：状态、configure、每帧 step 与对外 API（无 DOM、无 canvas） |
| `danmaku/scheduler/queue.js` | 入队、退回队列与排队上限 |
| `danmaku/scheduler/lanes.js` | 分桶索引、轨道查找与避让、速度 |
| `danmaku/scheduler/lifecycle.js` | 上屏定位、暂停恢复、回收、尺寸变化重排 |
| `danmaku/scheduler/stats.js` | 上屏延迟与丢弃率 |
| `danmaku/tex.js` | 文本与表情位图、LRU 缓存、每帧光栅化预算 |
| `danmaku/backend-2d.js` | Canvas 2D 清屏与 `drawImage` |
| `danmaku/backend-dom.js` | DOM 合成后端：每条弹幕一个节点，位移由 Web Animations 交给合成器 |
| `danmaku/webgpu/index.js` | 设备/格式/时间戳、render 入口 |
| `danmaku/webgpu/pipeline.js` | 着色器、管线、实例缓冲 |
| `danmaku/webgpu/atlas.js` | 1024² 起步、按需扩容的图集与纹理上传 |
| `danmaku/config.js` | 默认值、档位表、性能档、数值夹取 |
| `danmaku/metrics.js` | 性能面板统计口径：间隔抖动、响应延迟分位与单次采样 |
| `danmaku/repeat.js` | 重复合并与重复过滤互斥规则 |
| `danmaku/emoticon-text.js` | 关闭表情时的正文回退文本 |

`web/js/room/` 负责安全边距（`.danmaku-layer` 的 `top` / `bottom`）、去重、屏蔽与消息转发；
弹幕层只处理剩余区域内的轨道。

## 2. 运行模式

- **Worker**：画布经 `transferControlToOffscreen()` 转入渲染线程，主线程每帧发一条 `tick`。
  调度、光栅化、绘制都在渲染线程。
- **主线程回退**：无 `OffscreenCanvas` / `Worker`、渲染线程初始化失败、或 3 秒内未收到 `ready`，
换一块新画布，在同一份 `engine/` 上配 `backend-2d` 渲染。已转移的画布取不到 2D 上下文。
- **后端**：`auto` 与 `dom` 都先起 DOM 合成（见 §10），DOM 建不起来时 `auto` 继续试
  WebGPU，不可用再退回 Canvas 2D；`2d` 直接用 Canvas 2D；`webgpu` 只试 GPU，失败回退 2D。
  WebGPU 与 2D 上下文在同一块画布上互斥，切换 `renderer` 会换画布并重建渲染线程，
  屏上弹幕随旧线程一起清空。
- **DOM**：`renderer: 'dom'` 时不建渲染线程，改由主线程的 `backend-dom` 渲染：每条弹幕一个节点，
  位移交给合成器线程，主线程不逐帧重绘。本实例内 DOM 起不来一次后固定走画布，不再重试。
- 回退或重建时清空主线程的表情表：已转移的 `ImageBitmap` 不属于新的渲染引擎，需要重新加载。

## 3. 时钟与消息

帧时间取主线程 `requestAnimationFrame` 回调的时间戳（与 `performance.now()` 同源），随 `tick` 送进渲染线程，与视频状态无关。
渲染线程的 `performance.now()` 是另一套基准；只有位图光栅化预算用它计时，预算额度由 `tick` 附带的真实 rAF
间隔 `dt` 决定（高刷屏按比例压缩）。凡是与 `tick.now` 比较的量（入队时间、出生时间、离场时间、冻结时刻）都用传入值。
命中检测与解冻用引擎里最近一帧的 `clock`，主线程只送坐标；`clock` 为 0 时不处理悬停。

渲染线程用串行队列处理消息：`init` 要等 WebGPU 设备，期间到达的 `send` / `config` / `resize` /
`enabled` 依次排队，初始化完成后按序回放；积压的多条 `tick` 合并成最后一条。主线程收到 `ready`
前不发 `tick`。

主线程 → 渲染线程：

| 消息 | 负载 |
| --- | --- |
| `init` | `{ canvas, width, height, dpr, config, bodyFont }` |
| `config` | 配置快照，附带 `bodyFont` |
| `send` | `{ message }`，原始弹幕由引擎切段与量尺寸 |
| `image` / `image-failed` | `{ url, bitmap }`（transfer）/ `{ url }` |
| `resize` | `{ width, height, dpr }` |
| `tick` | `{ now }` |
| `hover` / `hover-leave` | `{ x, y }` / 无负载 |
| `fonts-ready` | 无负载 |
| `clear` / `enabled` / `stats` / `destroy` | 无负载 / `{ value }` / 无负载 / 无负载 |

渲染线程 → 主线程：

| 消息 | 负载 |
| --- | --- |
| `ready` | `{ backend }` |
| `backend` | `{ name, fallback? }` |
| `stats` | 已发、活跃、排队、丢弃、缓存张数 |
| `image-needed` | `{ url }` |
| `idle` | 无负载，渲染线程已清空，主线程据此停帧 |
| `error` | `{ message, stack }` |

帧率上限 `fps` 在主线程按屏幕刷新率的整数倍抽帧；`fps: 0` 跟随屏幕刷新率。
`enabled: false` 时主线程停止发 `tick`，渲染线程清屏并清空队列。

**帧时钟**：渲染线程把墙钟换算成引擎用的连续时钟，单帧最多推进 34 ms，超出部分直接丢弃，不做追赶。
位置由 `x = W − v·(now−born)/1000` 算出，掉帧不累计误差。停帧恢复时复位墙钟基准，停顿时长不计入下一帧间隔。

## 4. 配置

`config.js` 的 `FALLBACK_CONFIG` 是引擎默认值；`data/store/settings.js` 的 `DEFAULT_SETTINGS.danmaku` 是持久化默认值。
`DANMAKU_PRESETS` / `FPS_OPTIONS` / `PERF_OPTIONS` / `RENDERER_OPTIONS` 由设置页、直播间设置面板
与引擎共用。

| 项 | 取值 / 作用 |
| --- | --- |
| `font` | 12–48 px，`slotH = max(18, round(font * 1.35))` |
| `fontFamily` | 空串跟随界面字体；非空时包一层引号再接界面字体栈 |
| `weight` / `stroke` / `strokeWidth` | 字重、描边开关、描边宽度（设备像素取整） |
| `opacity` | 绘制时统一乘 `globalAlpha` / 实例 alpha，实时作用于屏上全部弹幕 |
| `area` / `lines` | 显示区域：`regionH = H * area / 100`；轨道数 `tracks = min(lines, floor(regionH / slotH))`，轨道间距 `pitch = max(slotH, round(regionH / tracks))` |
| `speed` | `slowest` / `slow` / `normal` / `fast` / `fastest` 五档，固定像素速度 |
| `queueWait` | 200–10000 ms，排队超时丢弃 |
| `fps` | 0 或 60 |
| `texCache` | 0 按性能档位取默认；500 / 300 覆盖位图缓存条数，字节预算按条数比例缩放 |
| `perf` | `balanced` / `smooth` / `ultra`，见下表 |
| `renderer` | `auto` / `dom` / `2d` / `webgpu` |
| `bigEmojiLines` | 1–5，按当前槽数收窄 |
| `emoji` | 关闭时整条按文本处理 |
| `safeTop` / `safeBottom` | 房间页写到容器留白，不进引擎 |

| 性能档 | 位图 DPR 上限 | `minSpace` | 描边 |
| --- | --- | --- | --- |
| `balanced` | 桌面 3 / 移动 2 | 26 | 开 |
| `smooth` | 2 | 22 | 开 |
| `ultra` | 1.75 | 18 | 关 |

**画布不降分辨率**：位图按 DPR 上限光栅化，`engine.applyConfig()` 用 `MAX_CANVAS_PIXELS` 回收后
直接作为画布 DPR。曾经试过把画布再乘一个缩放系数（0.75 / 0.5）来省带宽，但缩小再拉伸回屏幕
会让字形明显发糊，观感损失远大于带宽收益，已取消。

**亚像素渲染**：贴图坐标是浮点设备像素，不再在 JS 里 `Math.round`。WebGPU 用浮点实例坐标 +
`linear` 采样；Canvas 2D 用浮点 `drawImage` + `imageSmoothingEnabled = true`。两者都在合成阶段
做插值，位图本身仍按高分辨率光栅化，字形不会先在低分辨率生成。高刷屏（165/185Hz）上弹幕
连续移动，不再因每帧 1px 的取整抖动看起来「一顿一顿」。速度因此也不必再量化到整数像素/帧，
档位值与刷新率彻底无关。

**热更新**：入队时生成样式与尺寸快照，之后只读。改字号、字体、字重、描边、速度、区域、行数、
表情档位只影响后续弹幕；屏上弹幕按自己的快照跑完。字号变化按新 `slotH` 重建分桶索引，
不动弹幕位置。界面字体由主线程监听 `documentElement` 行内样式变化，字体栈变化后重做位图缓存。
`document.fonts.ready` 后也重做一次。

## 5. 数据模型

一条弹幕 Item：

```js
{
  id,                     // 自增，不复用
  kind,                    // 'scroll' | 'top' | 'bottom'
  segs,                    // [{ type:'text', text } | { type:'image', url, w, h }]
  style,                   // fontSize / fontFamily / weight / color / strokeWidth / slotH / box
  size, w, h,              // 量得的像素尺寸
  W, v,                    // 分配轨道时的画布宽、px/s
  top, born, exitAt,       // y、入轨时刻、离场时刻
  bottomGap,               // 底部弹幕入屏时的距底距离，画布变高矮后据此贴新底边
  frozenAt, frozenExitAt,  // 悬停冻结时刻、冻结前的离场时刻
  tex, images,             // 位图缓存条目、缺失的表情地址
  at,                      // 入队时刻
}
```

`born` 取「分配轨道成功的那一刻」。`position: 1` 为顶部、`2` 为底部，其余为滚动。

`style.box` 是本地弹幕的主题色方框：有值时位图在文字外画一圈 2.5px 方形描边与 16% 淡填充，
宽高按边框额外外扩，`item.w` / `item.h` 仍是文字尺寸，轨道计算不受影响。颜色由发送方在主线程从
`--accent` 取好随消息传入（渲染在 Worker 里，读不到 DOM 计算值）；DOM 后端用两层 `box-shadow`
绘制（内层淡填充、外层描边），同样不参与排版。

## 6. 轨道与避让

按真实像素区间避让，不建虚拟轨道。`buckets[k]` 收集与第 k 个槽位相交的活跃弹幕，
跨行弹幕登记到它覆盖的每个桶（桶按 `slotH` 切）；桶数覆盖 `max(regionH, H)`，
底部固定弹幕贴在画布底边。

候选轨道按整数槽索引 `i` 生成 `y = i * pitch`，条数 `floor((regionH - h) / pitch) + 1`，
到 `regionH - h` 为止；固定弹幕同理按槽索引向下搜索，边界用精确比较。

`pitch` 是轨道间距，独立于行高 `slotH`：显示区域大于「行数 × 行高」时，轨道在区域内均分。
所以区域拉满、只设两行时，两条轨道分别落在画面顶部与中部，而不是挤在顶部两行；
区域 50%、十行时则是十条均匀铺在半屏内。`pitch` 不低于 `slotH`，相邻轨道不会叠字；
取值取整，字形仍落在整数像素上。
对每个垂直相交的前车 `p`：

```
x_i(τ) = W - v_i * (τ - born_i)
gap    = W - (x_p(at) + w_p)
```

- `gap < minSpace`：拒绝。
- `v_i <= v_p`：只需看当前间距。
- `v_i > v_p`：`tCatch = at + (gap - minSpace) / (v_i - v_p) * 1000`，
  `tCatch < p.exitAt` 时拒绝。
- 前车是固定弹幕或处于冻结态：直接拒绝。

选轨自上而下取第一条能安全放下的轨道。相交查询复用同一个数组与递增标记，不按次分配集合。

速度采用固定档位（CSS 像素/秒），与屏幕宽度无关——同一档位在手机和桌面上速度一致，
屏幕越宽横穿越久，与 B 站行为一致：

| 档位 | `slowest` | `slow` | `normal` | `fast` | `fastest` |
| --- | --- | --- | --- | --- | --- |
| px/s | 60 | 110 | 160 | 210 | 260 |

```
v = 档位 px/s * (1 + 0.2 * min(1, w / (0.6 * W)))
```

长弹幕始终比同档基准快 20%。渲染端用亚像素坐标，速度不再量化到整数像素/帧——
那会在高刷屏上把相邻档位压到同一整数速度（如 160px/s 在 60fps 下被 round 到 180），
既丢失档位精度也抹平长弹幕加速。档位值现在与刷新率、屏幕宽度都无关。

### 固定弹幕

顶部从 `0` 向下找空档（不超过 `regionH`），底部从 `H - h` 向上找空档；
没有空档时按同类位置排序后堆叠，宁可压住滚动弹幕也不丢这条。显示时长 4200 ms，水平居中。
固定弹幕与滚动弹幕登记在同一套分桶里。

### 队列与回收

- 每帧最多上屏 40 条；先查轨道与固定弹幕位置，放得下才备位图，位图未就绪或放不下时留在 `pending` 且不占本帧额度。
- 顶部 / 底部弹幕插到滚动弹幕前面，优先上屏。
- `pending` 上限 500，超出丢最旧；等待超过 `queueWait` 丢弃并计入 `dropped`。
- 每 500 ms 原地压缩活跃数组，清除 `exitAt <= now` 的条目，有回收时重建分桶。
- 画布宽度变化后重算屏上滚动弹幕的 `W` / `v` / `born` / `exitAt`，保持当前 x 连续；
  完全落到新右边界之外的条目退回队列，从右边界重新进入（它们本来就不可见，留着只会占轨道）；
  冻结中的弹幕保持 `exitAt = Infinity` 并同步更新 `frozenExitAt`。
- 画布高度或显示区域变化后轨道间距保持 `pitch`，不压缩：滚动弹幕按新区域算最大轨道 `floor((regionH - h) / pitch) * pitch`，
  超出上界的退回队列（清 `born` / `exitAt`，插到滚动弹幕之前，位图与 `id` 保留）；底部固定弹幕按 `bottomGap` 贴住新底边，
  装不下时结束显示，不重播。顶部固定弹幕不动。退回条目照常受 `queueWait` 约束，排不上则丢弃。

## 7. 悬停暂停

命中检测在容器父级的 `mousemove` 上做，坐标换算到画布局部坐标后按包围盒匹配，取最后绘制的一条。
包围盒四边按位图描边余量 `padCss` 外扩，与绘制范围一致。弹幕层保持 `pointer-events: none`。

- 命中检测用引擎最近一帧的 `clock`，与屏上位置一致；冻结记 `frozenAt` 与 `frozenExitAt`，
  `exitAt` 置 `Infinity`，该条持续占轨。
- 位置用 `frozenAt` 计算，屏上静止；其他弹幕照常滚动。
- 恢复时 `born` 后移暂停时长，`exitAt = frozenExitAt + (clock - frozenAt)`，位置连续。
  固定弹幕按冻结前的固定时长顺延，不按滚动行程重算。
- 冻结项所在轨道在冻结期间不再放行新弹幕，其它轨道继续；鼠标离开播放区时恢复。

## 8. 文本、表情与位图

### 分段与尺寸

正文按表情 key 切成文本段与图片段。大表情只在正文单独一个 key 时生效，高度 = 行数 × 槽高；
小表情高度 = `fontSize * 1.35 * 0.92`。横条表情按大表情 10 字宽、小表情 8 字宽限宽后等比缩小。

关闭「显示弹幕表情」时，弹幕层与聊天栏共用 `plainEmoticonText()` 取回退正文：整条图片表情里
不带中括号的表情名补上方括号，已有 `[...]` 占位符与 Unicode emoji 保持原样。

### 位图

- 整条预渲染成一张位图，绘制时只 `drawImage`；key 为
  `fontSize|weight|fontFamily|strokeWidth|color|segs 摘要`。
- 位图按设备像素生成：字号放大到 `fontSize * dpr`，逐字排版按精确字宽累加、只在落笔时取整，
  基线为 `pad + round(contentH / 2)`。四周留描边余量，字身落在整数像素网格上；
  贴图到画布时用浮点设备像素坐标，由合成阶段做亚像素插值。
- 描边用上下左右四向字形副本，描边 ≥2 设备像素时补四个斜向副本，字色最后覆盖。
- 每帧生成张数按真实帧间隔缩放：60Hz 为 3 张 / 4 ms 预算，165Hz 为 1 张 / 1.8 ms；等待固化的位图上限 8 张。命中缓存不消耗预算。
- 绘制完成后位图固化为 `ImageBitmap`，2D 与 WebGPU 后端都按不可变快照绘制；
  固化未完成的条目留到下一帧上屏。淘汰与清空只解除缓存引用，屏上弹幕仍持有自己的位图。
- 缓存上限按档位：balanced 600 张 / 32 MB、smooth 400 张 / 20 MB、ultra 240 张 / 12 MB；
  LRU 淘汰只解除引用。`clear()` 只用于换 DPR 与字体就绪。
- 文本缓存命中时仍会调用后端的 `upload()`，WebGPU 用图集版本号短路。

### 表情图

表情由主线程用 `Image` 加载后 `createImageBitmap`，位图 transfer 给渲染线程。
`Image` 必须带 `crossOrigin = 'anonymous'`：未获 CORS 批准的 `ImageBitmap` 处于跨域污染状态，
`postMessage` 转移时抛 `DataCloneError`。切段时立刻在引擎里登记占位，位图未就绪的弹幕不上屏；
加载失败按无表情处理。表情表上限 300 条；淘汰、同址覆盖与销毁时关闭位图，
被 `pending` 条目引用的地址保留。

## 9. WebGPU 后端

- 1024² 起步、按需扩容到 4096² 的图集，四边各留 1 px gutter；每条弹幕一个实例（原点、尺寸、UV、alpha），
  一次 `draw(4, 条数)` 画完。实例缓冲按 36 字节/条增长，在写入实例数据前分配。
- `copyExternalImageToTexture` 带 `premultipliedAlpha: true`；画布 `alphaMode: 'premultiplied'`，
  混合为 `one / one-minus-src-alpha`。
- 图集放满时重建图集并递增版本号，`render` 在同一帧重填实例数据，让重建前已写入的 UV 按新图集重传；
  每帧最多重建一次，放不下的条目本帧跳过。位图缓存不清空。
- `getContext('webgpu')` 在初始化最后一步，拿到后画布不能回退 2D。
- `resize()` 在尺寸与 DPR 未变时直接返回；画布 DPR 与位图 DPR 一致，不主动降分辨率。
- **空屏短路提前**：滚动与固定集合都为空时，在任何实例缓冲准备与命令提交之前直接返回；
  上一帧画过、这一帧清空的，只提交一次清屏并复位 `painted`。
- **包围盒裁剪**：`instanceBounds()` 求本帧全部实例的像素并集，`setScissorRect()` 把实例绘制锁到
  弹幕活动条带。`loadOp: clear` 仍作用整张画布以避免上一帧残影，裁剪只减少实例光栅化的片元范围；
  弹幕稀疏地集中在顶部时，大片区域不进入绘制。

## 10. DOM 后端

`renderer: 'dom'` 走主线程的 `backend-dom.js`：每条弹幕一个 `.danmaku-dom-item` 节点，
滚动用 Web Animations API 驱动 `transform: translate3d()`，动画整段跑在 Chromium 合成器线程，
主线程只在新条目上屏、尺寸变化与悬停时介入。

- `needsBitmap: false`：引擎跳过位图生成与表情图等待，文本与表情由浏览器直接排版；
  `tex` 只用于 `measureText` 量宽，位图缓存恒为空。
- 节点池上限 240：离场节点先取消动画、隐藏再归还，复用时不重建 DOM。
- 宽度取自 `tex.measure`，滚动终点在文字宽度外多留 16px，兜住量宽与排版宽度的差与描边外扩。
- 描边用四向 `text-shadow` 近似，`strokeWidth` 上限 4px。
- 悬停暂停：`scheduler` 的 `frozenAt` 映射为 `anim.pause()` / `anim.play()`，位置停在原地后继续。
- 尺寸变化置位 `rebuild`，下一帧按新宽度重建全部动画。
- 与画布后端互斥：DOM 模式不建渲染线程；`renderer` 跨越该边界时整层重建。

## 11. 调试与校验

- `document.querySelector('.danmaku-canvas-host').__danmaku`：
  `items` / `fixed` / `sent` / `active` / `queued` / `dropped` / `cached` / `backend` /
  `engine`（仅主线程回退）/ `worker` / `update()` / `send()` / `clear()` / `stats()`。
- `stats` 每秒回传一次；Worker 路径的统计是异步快照。
- 引擎 `stats()` 另含 `tick`（上一帧渲染耗时）、`gpuMs`（WebGPU 时间戳测得的合成耗时，不支持为 `null`）、
  `canvasWidth` / `canvasHeight`、`dpr`（画布）、`texDpr`（位图）与 `canvasScale`（画布/位图比，当前恒为 1），
  可核对分辨率档位与 GPU 侧开销。

**流畅度统计**：rAF 帧率测的是主线程调度、渲染线程耗时测的是提交时间，两者都不能说明画面上的弹幕流是否顺。
判级只取与弹幕位移直接相关的出帧达成率和帧时钟钳制，其余读数作参考：

| 指标 | 来源 | 含义 |
| --- | --- | --- |
| `captureRatio` | `drawFps` / 目标帧率 | 出帧达成率。跟随屏幕时目标是 `rafFps`，限帧时是设定上限；120Hz 掉到 60 时约为 0.5 |
| `drawFps` | 引擎按墙钟统计，只计真正画出弹幕的帧 | 弹幕画面每秒更新几次，空屏不计入 |
| `clamp` / `droppedMs` | 帧时钟每秒统计 | 单帧推进超过 34ms 的钳制次数与被丢弃的时钟时长；参与流畅度判级 |
| `submitJitter` | 引擎按渲染线程墙钟统计相邻两帧的间隔，最近 1 秒时间窗 | 出帧间隔的平均绝对偏差 / 平均间隔；参考信息，不参与判级 |
| `submitSpikes` | 同上 | 间隔超过中位数 1.5 倍的帧占比；参考信息，不参与判级 |
| `presentJitter` / `rafFps` | 主线程按 rAF **原始时间戳**（vsync 时刻）统计 | 屏幕刷新节拍抖动与刷新率；参考信息，不参与判级。不减 `clockOffset`，不受平滑时钟影响 |
| `mainLagP95` | 主线程 `performance.now() - rAF 时间戳` | rAF 回调实际开始相对 vsync 的滞后（95 分位）；诊断参考 |
| `latency.p50` / `p95` / `max` / `samples` | 调度器最近 5 秒的入队到上屏耗时 | 弹幕流是否迟到；p95 比平均值更贴近体感，样本不足 1 条时不判级 |
| `dropRate` | 调度器最近 5 秒上屏结果的滚动窗口 | 丢弃率；按墙钟裁剪样本，按条数取窗口会让低弹幕量房间的数据迟迟不换血 |
| `gpuMs` | WebGPU 时间戳查询，每 30 帧采样一次 | GPU 合成耗时，区分 CPU 提交快但 GPU/合成链路排队的情况 |

`submitJitter` 采用平均绝对偏差口径：单个离群帧只占一个样本，不会把读数顶到几百并滞留整个窗口；
`submitSpikes` 按中位数取基准，偶发断档不会被均值带偏。`presentJitter` 仍用最大偏差口径，
它是主线程 vsync 节拍告警。三者测的都是 JS 侧投递节拍：弹幕位置只依赖累计帧时钟，
投递时刻抖动不改变位移，因此均不参与流畅度判级。

浮窗把指标分成两组，**分开判级、互不混算**：

- **流畅度**：出帧达成率 + `clamp`，取两者最差一项。达成率 ≥0.9 且每秒钳制 0 次为「流畅」，
  次档「偶有卡顿」，否则「明显卡顿」。抖动类指标、排队、延迟、丢弃都不参与这项。
- **拥塞程度**（弹幕流是否跟得上）：`latency.p95` + `dropRate`，另加排队条数作参考，窗口统一为最近 5 秒。
  p95 ≤200 ms 且丢弃率 ≤1% 为「顺畅」，次档「偶有迟到」，否则「明显拥塞」。

**当前屏上没有弹幕时没有「弹幕流」可评价**，两组都不参与判级，流畅度显示「无弹幕」、
拥塞程度显示「—」，避免过期统计把面板一直钉在红色。渲染后端、画布尺寸、缓存与渲染线程耗时
放在分隔线以下作技术细节。主线程回退路径每秒直接同步 `engine.stats()`，与 Worker 路径一致。
- 主线程回退时 `engine.clock` 是最近一帧的时间戳；命中判定按它计算，限帧时与 `performance.now()` 有偏差。
- `node tools/check-skin.mjs --verbose` 校验组件 CSS 变量契约，弹幕改动不影响它。
- 前端资源在 dev 也编译进二进制，改完 JS 必须重跑 `cargo build`；只重启 exe 不生效。

## 12. 边界

- 重复弹幕过滤、屏蔽词、SC 过滤在 `web/js/room/`，不进引擎。
- `safeTop` / `safeBottom` 由容器留白实现，引擎只感知留白后的尺寸。
- 渲染后端切换会清空屏上弹幕；字号与样式切换不会。
- 弹幕绘制不读取视频时间轴：缓冲、暂停、断流时弹幕照常滚动。
