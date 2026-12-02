# 自研弹幕引擎设计

目标版本 0.10.0。替换 `web/vendor/fly-barrage.js` 与 `web/js/danmaku.js` 里对该库的补丁。

## 1. 目标与非目标

目标：

- 弹幕的轨道调度、速度、队列由本项目自己实现，不再读写库的内部字段。
- 支持现有全部弹幕功能：字体、字号、粗细、描边与描边宽度、不透明度、速度、显示区域、显示行数、安全边距、文本表情与大门情、顶部/底部固定弹幕、开关、帧率上限。
- 任意参数变更只影响后续弹幕，不重建、不清屏、不闪。
- 密集房间（120 条/秒）下帧间隔 p95 不超过一帧预算，绘制耗时 1.5ms 内。

非目标：

- 不换渲染后端。canvas 2D 已实测够用：2600 条并发时每帧 2.4ms，占 16.7ms 预算的 14%。
- 不支持弹幕发送以外的写操作，不支持弹幕点选、举报等交互。
- 不实现 `dedupeMode: 'strict'` 之外的过滤逻辑，去重仍在 `room.js` 里做。

## 2. 现状问题

现有实现是在 fly-barrage 外面打补丁，痛点是库把「轨道」的中间状态藏在内部：

- 轨道表、`vtToVtsMap`、`gradeToVtsMap`、`realTrackNum` 都是内部字段，字号或尺寸变化后库会清空它们，外层要反射补回，否则弹幕 `show=true` 但 `top=undefined`，整层不显示且不报错。
- 大表情的跨行避让要靠 `registerOccupancy()` 手工补登记到相交轨道，`dropInstance()` 再摘掉。
- 满轨实例回收要自己实现（库只增不减），且认「刚发的那条」只能靠发送前后取差集。
- 字号变化必须整层重建，屏上弹幕闪一下。
- 速度要在 `send()` 之后按轨道反向 `setSpeed()`，再手工跑一次库的追尾限速。

这些都是同一个原因：调度不在自己手里。

## 3. 总体架构

```
room.js ──► danmaku.js（薄入口，签名不变）
                │
                ▼
        danmaku/index.js        主线程：画布、尺寸、指针、表情加载
                │  postMessage（init/config/resize/send/hover/tick）
                ▼
        danmaku/worker.js       渲染线程：消息分发
        ├── engine.js           设置、成条、调度、渲染（无 DOM）
        ├── scheduler.js        轨道分配、队列、速度（纯逻辑）
        ├── tex.js              文本/表情位图生成与 LRU 缓存
        ├── backend-2d.js       Canvas 2D 绘制
        ├── backend-webgpu.js   GPU 合成（图集 + 实例化四边形）
        └── config.js           默认值与档位表
```

`index.js` 在 `transferControlToOffscreen()` 之后只收发消息，动画与光栅化都不占主线程。
不支持 `OffscreenCanvas`、或 Worker 起不来时，主线程用同一份 `engine.js` 配 `backend-2d` 直接渲染；
此时换一块新画布，已转移的旧画布取不到 2D 上下文。

**时钟**：帧时间由主线程的 `requestAnimationFrame` 提供，随 `tick` 消息送进 Worker。
Worker 自己的 `performance.now()` 与主线程不是同一个基准，凡是要和 `tick` 的 `now` 比较的地方
（入队时间、光栅化预算）都必须用传入值或线程内自己的时钟，混用会让队列全部超时丢弃。

**表情**：主线程用 `Image` 加载后 `createImageBitmap`，位图随消息转移给 Worker；
Worker 里未就绪的弹幕不进轨道。

## 4. 数据模型

### 4.1 配置快照

```js
// 入队时生成，之后不再变；屏上每条弹幕都持有一份。
{
  fontSize, fontFamily, fontWeight,
  color, strokeWidth,          // strokeWidth = 0 表示不描边
  slotH,                       // 当次字号对应的行高，px
  speed,                       // 设置里的秒数
  opacity,                     // 全局，绘制时乘，不参与快照
}
```

### 4.2 弹幕 Item

```js
{
  id,                          // 自增，不复用
  kind: 'scroll' | 'top' | 'bottom',
  segs: [{ type: 'text', text } | { type: 'image', imgId, w, h }],
  w, h,                        // 整条像素尺寸（含描边与表情）
  rows,                        // 占几条槽位；文本弹幕为 1，大门情为 bigEmojiLines
  v,                           // px/s
  born,                        // 进入轨道的时刻（ms），不是入队时刻
  exitAt,                      // born + (W + w) / v * 1000
  top,                         // 实际 y
  bitmap,                      // 预渲染位图，就绪前为 null
}
```

`born` 取「分配轨道成功的那一刻」，不用入队时刻。排队 1 秒的弹幕若用入队时刻算位置，上屏瞬间会从画面中间冒出来。

### 4.3 轨道与分桶

不用虚拟轨道。用**真实像素区间**做避让，槽位只是候选 y 的生成方式：

```js
slotH = lineHeightFor(fontSize)        // max(18, round(fontSize * 1.35))
regionH = min(H * area / 100, lines * slotH)
candidates = [0, slotH, 2*slotH, ...]  // 到 regionH - h 为止
```

分桶加速：`buckets[i]` 存放与第 i 个槽位垂直相交的活跃弹幕（跨行弹幕登记到它覆盖的每个桶）。判定只看目标槽位的桶。

字号变化时桶按新 `slotH` 重建，把活跃弹幕重新登记一遍。这是 O(n) 的索引重建，不动任何渲染状态。

## 5. 轨道分配

### 5.1 可用判定

新弹幕 `i` 在候选 y 上是否可放，等价于「与所有垂直相交的活跃弹幕都不重叠」：

对每个垂直相交的前车 `p`：

```
x_i(τ) = W - v_i * (τ - born)
r_i(τ) = x_i(τ) + w_i
要求：x_i(τ) - r_p(τ) >= minSpace，τ ∈ [born, p.exitAt]
```

令 `d(τ) = x_i(born) - r_p(born) - (v_i - v_p)(τ - born)`：

- `v_i <= v_p`：最小值在 `τ = born`，只需 `W - r_p(born) >= minSpace`。
- `v_i > v_p`：追上的时刻 `tCatch = born + (W - r_p(born) - minSpace) / (v_i - v_p)`，
  要求 `tCatch >= p.exitAt`。

`minSpace` 沿用性能档位的 18 / 22 / 26 px。

### 5.2 选轨顺序

自上而下取**第一条能安全放下的轨道**：从 y=0 起逐槽判定，命中即用。

- 前车还在屏上但间距足够时仍复用该轨，不因为下面有空轨就换轨。稀疏时几条弹幕聚在顶部同一行滚动，不会一条一轨摊成纵向长蛇。
- 靠前轨道都会撞车时才顺延到下一轨。密集时自然向下铺开，挤满全部轨道才进队列。
- 同一轨道在「前车尾部距右边界 >= minSpace」之前不放新弹幕，这条约束就是同轨的复用间隔。

### 5.3 队列

- 入队即尝试上屏。分配失败才进 `pending`，FIFO。
- 排空不在固定间隔上做，而是「每帧尝试一次，能放就放」。旧实现的 `sendGap` 估算 + 单次最多 3 条是节奏不均的直接原因，新引擎不再有发送节流——轨道本身就是限流器。
- 等待上限由设置 `danmaku.queueWait` 决定，档位 600 / 800 / 1000 / 1200 / 1600 / 2000 / 3000 ms，默认 1200。超时丢弃并计入 `dropped`。迟到的弹幕比丢掉的弹幕更破坏观感。
- `pending` 上限 500，超出丢最旧。
- 每帧从 `pending` 尝试分配的条数上限 40，避免一帧内做几万次判定。
- 不实现「上屏后撤下重排」这条路径（旧实现的 `full` → `dropInstance` → 回队尾）。

## 6. 速度模型

按要求：**所有轨道同一基础速度**，不再做轨道差速；只在基础速度上按弹幕长度给附加速度。

```
wRef   = 最近 64 条入队弹幕宽度的中位数（不足 8 条时取 W * 0.3）
vBase  = (W + wRef) / duration                // duration = 设置里的秒数，3~20
v      = vBase * (1 + 0.35 * min(1, w / (0.6 * W)))
```

- 宽度等于中位数的弹幕速度与旧版一致，改版不改变既有手感。
- 宽度达到画布 60% 时长弹幕快 35%，更宽的按 35% 封顶。
- 短弹幕略慢于 `vBase`？不会：公式只加不减，短弹幕 = `vBase`。
- 宽度中位数抗单条长弹幕干扰，避免整层速度被拉动。

`speed` 设置改动只影响后续入队弹幕，屏上保持各自的速度。速度逐条不同，追尾判定必须按各条自己的 `v` 计算（见 5.1），不能用一个全局值近似。

## 7. 热更新：不重建全屏

核心规则：**入队即快照，之后只读**。

| 参数 | 生效方式 |
| --- | --- |
| `font` 字号 | 新快照 + 槽位网格按新 `slotH` 重建索引；屏上旧的按原 `top`/`rows` 跑完 |
| `fontFamily` / `weight` | 新快照；文本缓存 key 含字体与粗细，旧缓存自然淘汰 |
| `stroke` / `strokeWidth` | 新快照 |
| `speed` | 新快照，屏上保持原速 |
| `emoji` / `bigEmojiLines` | 新快照，已展开的表情不变 |
| `area` / `lines` | 只改候选 y 的范围；旧弹幕跑完离场，不移动 |
| `safeTop` / `safeBottom` | 外层容器留白，尺寸变化走 `resize` |
| `opacity` | 不走快照，绘制时统一乘 `globalAlpha`，实时生效 |
| `fps` / `perf` | 调度层实时 |
| `enabled` | 实时，关闭时清空待发队列，屏上的直接消失 |

字号变化的具体流程：

1. 计算新 `slotH`，重建分桶索引，把活跃弹幕按新桶高重新登记。
2. 新弹幕的候选 y 用新 `slotH` 生成，避让仍按真实像素区间判定。
3. 旧弹幕的 `top` 不动、`rows` 不动，跑完为止。

因此新旧字号可以同屏共存，最多是槽位错开半行，不会重叠、不会闪、不需要清屏。B 站的「改变字号只影响后续弹幕」就是同一套做法。

排队中的弹幕在入队时已经生成快照，出队时沿用旧参数；这样做的好处是排队等待期间参数改动不会让已排队的弹幕突然换尺寸。

## 8. 文本与表情渲染

### 8.1 分段

`text` 里把表情占位替换为图片段，得到 `segs`。文本段宽度用 `ctx.measureText` 量，图片段宽度按 `fitEmoticon` 规则算（大表情高度 = `bigEmojiLines * slotH`，小表情高度 = `fontSize * 1.35 * 0.92`，横条表情按 10 字宽 / 8 字宽限宽等比缩）。

### 8.2 位图缓存

整条弹幕预渲染成一张离屏位图（文字段填充 + 描边，图片段 `drawImage`），绘制时只 `drawImage`。

- 位图按设备像素生成：字号放大到 `fontSize * dpr`，字形直接按目标分辨率光栅化。
  逐字排版时**累加用精确字宽、只在落笔时取整**：每个字都按取整后的宽度累加，每个字最多少半像素，
  一句话四十个字能压缩十几个像素，末尾的字挤在一起。
- 位图四周留余量：不描边时也留一像素，字形抗锯齿会溢出一半分像素，贴着边缘会被裁掉。
- 描边不用 `strokeText`：线宽居中，向内吃掉的半像素会把「田」这类小格子的空隙填死。
  改为按上下左右四个方向各填一遍字形副本（等价于网页 `text-shadow`），再由字色覆盖，
  描边只落在轮廓外。一像素以上才补四个斜向副本——斜向会把小格子的角也填满。
- key：`fontSize|fontFamily|weight|strokeWidth|color|segs 摘要`。
- 命中率来自重复弹幕（密集房间大量重复的「666」），同样式同内容的弹幕共用一张位图。
- 上限：条目 600 张且总字节 32MB，超限按 LRU 淘汰；淘汰只解除缓存引用，不清空画布——
  屏上弹幕仍持有自己的位图，就地清空会让正在飞的几条变空白。`clear()`（换 DPR、字体就绪）同理。
- 每帧最多生成 3 张、或累计 4ms 为限，超出的排到下一帧。描边按字形副本铺开，一条长弹幕要几百次填充。

### 8.3 位图未就绪

位图生成完成前弹幕不进入轨道，`born` 在就绪后置位。这样不会出现「先出位置、后出文字」。

## 9. 固定弹幕

顶部（`position: 1`）与底部（`position: 2`）：

- 各自维护一个「已占区间」列表，按 `exitAt` 出队。
- 顶部从 `0` 向下堆叠，底部从 `regionH - h` 向上堆叠，取第一个没有弹幕的高度区间；
  轨道全满时按同类堆叠，宁可压住滚动弹幕也不丢这条。
- 显示时长 4200ms，居中显示，不横向滚动。
- 固定弹幕与滚动弹幕登记在同一套分桶里：滚动弹幕不会放到固定弹幕占用的高度。

## 9.1 悬停暂停

鼠标移到某条弹幕上，该条停在原处，移开后继续。

- 命中检测在容器父级（`.stage`）的 `mousemove` 上做，坐标换算到画布局部坐标后按包围盒匹配，
  取最后绘制的一条（最上层）。`.danmaku-layer` 保持 `pointer-events: none`，不影响控制条与双击全屏。
- 暂停记 `frozenAt`，位置用 `frozenAt` 计算；恢复时把 `born` 与 `exitAt` 一起后移同样的时长，
  位置连续，回收时机也顺延。
- 暂停期间其他弹幕照常滚动，新弹幕的追尾判定按前方弹幕的 `exitAt`（已顺延）计算。
- 鼠标离开播放区时恢复。

## 10. 帧调度与性能

- 驱动：主线程 `requestAnimationFrame` 里按帧率上限过滤后发一条 `tick`，Worker 收到后推进一帧。
  主线程每帧只做一次 `postMessage`，绘制与光栅化都在渲染线程。
- 时钟：`performance.now()` 单调墙钟，与视频状态无关（缓冲、断流时弹幕照常滚）。
- 每帧：`clearRect`（按设备像素整幅清）→ 遍历活跃数组（按 `exitAt` 已过期的不画）→ `drawImage`。
- 绘制全程在设备像素上做：画布不设缩放变换，位置取整为 `Math.round(x * dpr)`，位图用三元
  `drawImage(bitmap, dx, dy)` 原尺寸贴上。目的尺寸一旦是分数（例如 `width / dpr` 配 `scale(dpr)`），
  浏览器会对字形做双线性重采样，细笔画发虚、描边发灰。
- 画布样式尺寸写成 `deviceWidth / dpr`，设备像素与物理像素保持 1:1。
- 回收：每 500ms 扫一次活跃数组，原地压缩（尾指针），不 `filter` 新建数组。旧实现每帧 `filter` 是 GC 停顿的来源之一。
- DPR：`min(devicePixelRatio, 2)`（沿用移动端结论）。
- 帧率上限：沿用 `danmaku.fps`，用 rAF 计步抽帧，阈值取 `interval * 0.75`（60Hz 屏上的抖动容差）。

### 10.1 WebGPU 后端

设置里的「渲染后端」有自动、Canvas 2D、WebGPU 三项；自动时先试 WebGPU，不可用回退 2D。
文字仍由 2D 光栅化成位图（与 2D 后端逐像素一致），差别在合成方式：

- 所有位图放进一张 2048×2048 的图集；每条弹幕一个实例（原点、尺寸、UV、透明度），
  每帧只写实例缓冲，`draw(4, 条数)` 一次画完。
- 实例缓冲按 36 字节/条，只增不减；图集放满时整张重建，靠版本号让屏上弹幕重新上传。
- 图集里每张位图四周留一像素空隙：UV 在边界处的半像素采样误差会取到邻居的颜色，
  关掉描边后表现为文字边缘出现别的弹幕的彩色杂边。
- 画布 `alphaMode: 'premultiplied'`，混合用 `one / one-minus-src-alpha`，直接叠在视频上。
- `copyExternalImageToTexture` 必须带 `premultipliedAlpha: true`：Canvas 2D 的像素本身是预乘的，
  按默认值上传会被反预乘，字形边缘的覆盖率丢失，混合后每个半透明像素都变成实色。
  表现为关掉描边时文字边缘全是硬台阶，开着描边时被黑色轮廓盖住、看不出来。
- 取 `webgpu` 上下文放在初始化的最后一步：拿到之后这块画布不能再退回 2D。
- 性能档位沿用 `PERF_PROFILES`：只调 DPR 上限、`minSpace`、是否描边。

## 11. Worker 化（阶段 B）

### 11.1 消息协议

主线程 → worker：

| 消息 | 负载 |
| --- | --- |
| `init` | `{ canvas, dpr, config }`，canvas 为 `transferControlToOffscreen()` 的结果 |
| `config` | 配置快照参数（与 `update()` 入参同构） |
| `push` | `{ items: [...] }`，`segs` 里的图片用 `imgId` 引用 |
| `image` | `{ imgId, bitmap }`，`bitmap` 以 transfer 传出 |
| `resize` | `{ w, h, dpr }` |
| `clear` / `enabled` | 无负载 / `{ value }` |

worker → 主线程：

| 消息 | 负载 |
| --- | --- |
| `stats` | 每 2 秒：活跃条数、队列长度、丢弃数、帧耗时 p95 |
| `need-image` | `{ url }`，worker 拿不到跨域图片时回退请求 |

### 11.2 表情图

B 站表情没有 CORS 头，worker 里直接 `fetch` 或 `createImageBitmap(url)` 会失败。流程：worker 发现缺图 → 发 `need-image` → 主线程 `fetch(url).blob()` → `createImageBitmap` → transfer 回 worker。

### 11.3 字体与回退

- 主线程 `document.fonts.ready` 后发一次 `config`，让 worker 按最终字体重新光栅化。
- 初始化失败（无 `OffscreenCanvas` 或 `transferControlToOffscreen`）或 3 秒内没有首帧统计，自动切 `backend-2d`，并打一条 `frontend_log`。
- 引擎选择：`danmaku.engine = 'auto' | 'main' | 'worker'`，默认 `auto`，设置页只在开发版露出。

## 12. 对外接口

`web/js/danmaku.js` 保留为对外入口，转出 `danmaku/index.js`：

```js
createDanmakuLayer(container, video, config) -> {
  update(config), send(message), setEnabled(bool),
  clear(), reset(), prune(), get sent, destroy()
}
```

- `DANMAKU_PRESETS` / `FPS_OPTIONS` / `PERF_OPTIONS` 原样保留，设置页与直播间设置面板继续引用。
- `reset()` 只用于直播流重连：清空屏上与队列，时钟原点重置。

`send(message)` 的入参沿用现有字段：`text`、`color`、`position`、`user`、`emoticons[{ key, url, width, height, big }]`。

## 13. 文件与迁移

新增：

```
web/js/danmaku/index.js         对外 API（组装调度、位图、渲染）
web/js/danmaku/scheduler.js     轨道、队列、速度、回收（不依赖 DOM）
web/js/danmaku/tex.js           文本与表情位图、LRU
web/js/danmaku/config.js        默认值、档位表、性能档
web/js/danmaku/backend-2d.js    主线程渲染
```

修改：`web/js/danmaku.js`（改为薄入口）、`web/index.html`（去掉库的 `<script>`）、
`web/js/pages/room.js`（去掉库可用性判断）、`web/js/pages/settings.js`（新增队列等待项、许可表去掉库）、
`web/js/store.js`（新增 `danmaku.queueWait`）、`web/room.css`（canvas 尺寸）。

删除：`web/vendor/fly-barrage.js`、`danmaku.js` 里所有对库内部字段的补丁。

里程碑（一版直接切，不保留旧库）：

- 新引擎与主线程后端一次性接入，旧库与补丁代码同时删除，不回退两套并存。
- `danmaku.queueWait` 进设置页「性能」组，作为队列等待上限的可选项。
- Worker 后端（阶段 B）后续接入：`scheduler` 与 `tex` 不依赖 DOM，迁移时只换后端。
  跨域表情图需主线程转位图后传入，取图失败的表情按文本降级。

版本号一次改到 0.10.0（`tauri.conf.json`、`Cargo.toml`、`Cargo.lock`、`FALLBACK_VERSION`、`README.md` 徽标），CHANGELOG 开 0.10.0 段。

## 14. 验收

功能：

- 字号、字体、粗细、描边与宽度、不透明度、速度、区域、行数、安全边距逐项可调且即时生效。
- 文本表情、内嵌小表情、大门情（1~5 行）显示与占轨正确。
- 顶部 / 底部固定弹幕居中显示，与滚动弹幕互不干扰。
- 开关、清屏、直播流重连后恢复正常。

热更新（本次重点）：

- 播放中连续改字号 3 次：屏上弹幕不消失、不闪烁、不重排；新弹幕按新字号，旧弹幕跑完。
- 改速度、描边、粗细、表情开关同样只影响后续弹幕。
- 改不透明度即时作用于屏上全部弹幕。

性能（斗鱼 6979222，120 条/秒，165Hz 屏）：

- 绘制耗时 p95 ≤ 1.5ms，帧间隔 p95 ≤ 20ms，单帧最差 ≤ 34ms。
- 活跃条数稳定在 150~250，不随时长增长。
- 同文本弹幕命中缓存率 ≥ 60%。

平台：

- MuMu arm64 连续播放 30 分钟，内存平稳、无崩溃。
- 全屏切换、清晰度切换、双窗口切换、聊天区收起展开后坐标正确。
- 移动端 dpr 2 下文字锐利，无锯齿。

## 15. 风险

- **Worker 首帧延迟**：初始化到首帧之间会有短暂空白，用「初始化完成前不上屏、完成后一次性补齐活跃弹幕」规避；失败自动回退主线程。
- **表情跨域**：依赖主线程取图后 transfer，主线程 `fetch` 失败时该表情降级为 `[表情名]` 文本。
- **字体在 worker 内未就绪**：以 `document.fonts.ready` 为准，未就绪期间用系统字体栈，就绪后重建缓存。
- **新旧字体缓存膨胀**：换字体或字号时旧位图仍在 LRU 里，靠 32MB 上限兜底，不主动清缓存（清了会造成密集房间重新光栅化）。
