// 弹幕调度：队列、轨道避让、速度、回收。
// 不依赖 DOM 与 canvas，主线程与 Worker 共用。

import { LINE_HEIGHT_RATIO, QUEUE_WAIT_DEFAULT, QUEUE_WAIT_MIN } from './config.js';

/// 长弹幕附加速度：宽度达到画布这个比例时加到上限。
const LENGTH_FULL_RATIO = 0.6;

/// 长弹幕附加速度上限：最多快 20%，避免长弹幕占屏过久又不至于速度差异明显。
const LENGTH_GAIN = 0.2;

/// 每帧最多上屏的条数。只统计真正放上轨道的条目，放不下的不占额度。
const DRAIN_PER_FRAME = 40;

/// 连续备不到位图的条目数上限。位图预算按帧计，预算耗尽后同一帧里后面的条目
/// 同样备不出来，继续逐条找轨道只是重复计算，整批留到下一帧。
const PREPARE_MISS_LIMIT = 3;

/// 待发队列上限，超出丢最旧。
const PENDING_LIMIT = 500;

/// 回收过期弹幕的间隔。
const PRUNE_INTERVAL = 500;

/// 拥塞统计的时间窗（毫秒）。丢弃率与延迟只看最近 5 秒，累计值会被开播初期的丢失长期污染，
/// 按条数取窗口又会让低弹幕量的房间样本隔很久才换血。
const CONGESTION_WINDOW_MS = 5000;

/// 固定弹幕的显示时长。
const FIXED_DURATION = 4200;

export function lineHeightFor(fontSize) {
  return Math.max(18, Math.round(fontSize * LINE_HEIGHT_RATIO));
}

/// 原地压缩：保留 keep 为真的元素，不新建数组。
function compact(list, keep) {
  let write = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (keep(list[i])) list[write++] = list[i];
  }
  list.length = write;
}

/**
 * @param {object} options
 * @param {number} options.maxWait 排队上限（毫秒），超时丢弃
 */
export function createScheduler({ maxWait = QUEUE_WAIT_DEFAULT } = {}) {
  // 相交查询复用同一个数组与递增标记，避免每次判定分配 Set。
  const scratch = [];
  let mark = 0;
  // 入队到上屏的耗时样本（毫秒）。延迟分布比「丢弃了多少条」更能反映弹幕流有没有跟上。
  // 每个样本带墙钟时间，查询时按最近 CONGESTION_WINDOW_MS 裁剪。
  const latencies = [];
  // 最近时间窗内的上屏结果：true 成功、false 丢弃。
  const outcomes = [];

  /// 写入带时间戳的样本。curated：样本按时间递增，超期的从头部移走。
  function record(list, entry) {
    const now = performance.now();
    list.push({ at: now, value: entry });
    while (list.length && now - list[0].at > CONGESTION_WINDOW_MS) list.shift();
  }

  /// 剔除已过期的样本，避免长时间无弹幕时旧数据一直占着窗口。
  function pruneSamples(list) {
    const now = performance.now();
    while (list.length && now - list[0].at > CONGESTION_WINDOW_MS) list.shift();
  }

  const state = {
    width: 0,
    height: 0,
    slotH: 30,
    regionH: 0,
    minSpace: 26,
    baseSpeed: 240, // CSS 像素/秒，来自档位表，与屏幕宽度和刷新率都无关
    maxWait,
    items: [],
    fixed: [],
    pending: [],
    buckets: [],
    sent: 0,
    dropped: 0,
    pruned: 0,
    lastPrune: 0,
  };

  /// 桶要覆盖整块画布：底部弹幕贴在画布底边，不在显示区域内。
  function slotCount() {
    return Math.max(1, Math.ceil(Math.max(state.regionH, state.height) / state.slotH));
  }

  /// 按当前槽高重建分桶，把活跃弹幕重新登记一遍。
  /// 只重建索引，不改任何弹幕的位置；位置由 rescaleHeight 按锚点还原。
  /// 固定弹幕（顶部/底部）也登记，滚动弹幕据此避开它们所在的高度。
  function reindex() {
    const slots = slotCount();
    const buckets = new Array(slots);
    for (let i = 0; i < slots; i += 1) buckets[i] = [];
    for (const item of state.items) indexItem(buckets, item);
    for (const item of state.fixed) indexItem(buckets, item);
    state.buckets = buckets;
  }

  function indexItem(buckets, item) {
    const from = Math.max(0, Math.floor(item.top / state.slotH));
    const to = Math.min(buckets.length - 1, Math.floor((item.top + item.h - 1) / state.slotH));
    for (let i = from; i <= to; i += 1) buckets[i].push(item);
  }

  function configure(next) {
    const prevSlot = state.slotH;
    const prevRegion = state.regionH;
    const prevHeight = state.height;
    if (next.width !== undefined) state.width = next.width;
    if (next.height !== undefined) state.height = next.height;
    if (next.slotH !== undefined) state.slotH = Math.max(8, next.slotH);
    if (next.regionH !== undefined) state.regionH = Math.max(0, next.regionH);
    if (next.minSpace !== undefined) state.minSpace = Math.max(0, next.minSpace);
    if (next.baseSpeed !== undefined) state.baseSpeed = Math.max(1, next.baseSpeed);
    if (next.maxWait !== undefined) state.maxWait = Math.max(QUEUE_WAIT_MIN, next.maxWait);
    if (state.height !== prevHeight || state.regionH !== prevRegion) rescaleHeight(prevHeight, prevRegion);
    if (state.slotH !== prevSlot || state.regionH !== prevRegion || state.height !== prevHeight) reindex();
  }

  /// 画布尺寸变化后重算屏上弹幕的纵向位置，行距始终是 slotH，不压缩：
  /// 滚动弹幕按新显示区域算最大轨道，超出上界的退回队列重新排队；
  /// 底部弹幕贴住新底边，画布装不下的结束显示；顶部弹幕不动。
  function rescaleHeight(prevHeight, prevRegion) {
    if (state.regionH !== prevRegion && prevRegion > 0 && state.regionH >= state.slotH) {
      let write = 0;
      for (const item of state.items) {
        const limit = Math.floor((state.regionH - item.h) / state.slotH) * state.slotH;
        if (item.top > limit) {
          requeue(item);
          continue;
        }
        state.items[write++] = item;
      }
      state.items.length = write;
    }
    if (state.height !== prevHeight && prevHeight > 0) {
      let write = 0;
      for (const item of state.fixed) {
        if (item.kind === 'bottom') {
          const top = state.height - item.h - item.bottomGap;
          // 画布装不下时直接结束，不让同一条公告重播。
          if (top < 0) continue;
          item.top = top;
        }
        state.fixed[write++] = item;
      }
      state.fixed.length = write;
    }
  }

  /// 退回队列：位置与离场时刻清零，位图与 id 保留，下一帧自动回收节点。
  /// 插到滚动弹幕之前（与固定弹幕同等优先），否则排不上队仍会被等待上限丢掉。
  /// 队列已满时丢弃，不突破 PENDING_LIMIT。
  function requeue(item) {
    item.born = 0;
    item.exitAt = 0;
    item.frozenAt = 0;
    item.frozenExitAt = 0;
    item.at = 0;
    if (state.pending.length >= PENDING_LIMIT) {
      state.dropped += 1;
      record(outcomes, false);
      return;
    }
    const at = state.pending.findIndex((queued) => queued.kind === 'scroll');
    if (at < 0) state.pending.push(item);
    else state.pending.splice(at, 0, item);
  }

  /// 速度档位给的是固定像素/秒，与画布宽度无关；长弹幕最多快 20%。
  /// 再按实测出帧频率量化到「每帧整数像素」，消除高刷屏上 round 抖动导致的集体发顿。
  /// 固定档位像素/秒，长弹幕最多快 20%。渲染端用亚像素坐标，
  /// 不再把速度对齐到整数像素——那会在高刷屏上把相邻档位压到同一整数速度。
  function speedFor(item) {
    const width = Math.max(1, state.width);
    const gain = LENGTH_GAIN * Math.min(1, item.w / (LENGTH_FULL_RATIO * width));
    return state.baseSpeed * (1 + gain);
  }

  /// 收集与 [y0, y1] 垂直相交的活跃弹幕。结果写进复用数组，调用期间不可嵌套查询。
  function bucketItems(y0, y1) {
    const out = scratch;
    out.length = 0;
    mark += 1;
    const from = Math.max(0, Math.floor(y0 / state.slotH));
    const to = Math.min(state.buckets.length - 1, Math.floor((y1 - 1) / state.slotH));
    for (let i = from; i <= to; i += 1) {
      const bucket = state.buckets[i];
      if (!bucket) continue;
      for (const item of bucket) {
        if (item._mark === mark) continue;
        item._mark = mark;
        out.push(item);
      }
    }
    return out;
  }

  /// 新弹幕放在 y 上是否与同高度的前车冲突。判定按各条自己的速度计算。
  function canPlace(item, y, at) {
    const others = bucketItems(y, y + item.h);
    for (const prev of others) {
      if (prev === item || prev.exitAt <= at) continue;
      if (prev.top + prev.h <= y || prev.top >= y + item.h) continue;
      // 顶部/底部弹幕不动，同高度不放滚动弹幕，否则两层文字叠在一起。
      if (prev.kind !== 'scroll') return false;
      // 被鼠标停住的前车不会让位，同轨道不再放新弹幕。
      if (prev.frozenAt) return false;
      // 前车在 at 时刻的右边界。
      const prevX = prev.W - (prev.v * (at - prev.born)) / 1000;
      const gap = state.width - (prevX + prev.w);
      if (gap < state.minSpace) return false;
      // 更慢的追不上，只需看当前间距。
      if (item.v <= prev.v) continue;
      const catchAt = at + ((gap - state.minSpace) / (item.v - prev.v)) * 1000;
      if (catchAt < prev.exitAt) return false;
    }
    return true;
  }

  /// 滚动弹幕找轨道：自上而下返回第一条能安全放下的 y，没有空轨返回 -1。
  /// 前车还在跑但安全距离够时仍复用该轨道，稀疏时几条弹幕聚在纵向一小块；
  /// 只有靠前轨道都会撞车才顺延到下一轨，密集时自然铺开。
  function findScrollLane(item, now) {
    const maxY = state.regionH - item.h;
    if (maxY < 0) return -1;
    const lanes = Math.floor(maxY / state.slotH) + 1;
    for (let i = 0; i < lanes; i += 1) {
      const y = i * state.slotH;
      if (canPlace(item, y, now)) return y;
    }
    return -1;
  }

  /// 高度区间 [y, y+h) 上是否已经有活着的弹幕。
  function occupied(y, h, now, self) {
    for (const other of bucketItems(y, y + h)) {
      if (other === self || other.exitAt <= now) continue;
      if (other.top + other.h <= y || other.top >= y + h) continue;
      return true;
    }
    return false;
  }

  /// 固定弹幕找位置：先找不与任何弹幕重叠的空档，顶部自上向下、底部自下向上。
  /// 顶部弹幕限制在显示区域内；底部弹幕贴画布底边，不受显示区域与行数限制，
  /// 否则只开两行时底部弹幕会跑到画面顶上。
  /// 没有空档时按同类堆叠，宁可压住滚动弹幕也不丢这条。返回 -1 表示放不下。
  function findFixedY(item, now) {
    const base = item.kind === 'top' ? state.regionH : state.height;
    const lanes = Math.max(1, Math.floor(base / state.slotH) + 1);
    let y = -1;
    if (item.kind === 'top') {
      for (let i = 0; i < lanes; i += 1) {
        const top = i * state.slotH;
        if (top + item.h > base) break;
        if (!occupied(top, item.h, now, item)) {
          y = top;
          break;
        }
      }
    } else {
      for (let i = 0; i < lanes; i += 1) {
        const top = base - item.h - i * state.slotH;
        if (top < 0) break;
        if (!occupied(top, item.h, now, item)) {
          y = top;
          break;
        }
      }
    }

    if (y < 0) {
      // 堆叠按位置顺序扫描；插入顺序不保证按 top 排列。
      const same = state.fixed
        .filter((other) => other.kind === item.kind && other.exitAt > now)
        .sort((a, b) => a.top - b.top);
      if (item.kind === 'top') {
        y = 0;
        for (const other of same) {
          if (y + item.h <= other.top) break;
          y = Math.max(y, other.top + other.h);
        }
        if (y + item.h > base) return -1;
      } else {
        y = base - item.h;
        for (let i = same.length - 1; i >= 0; i -= 1) {
          const other = same[i];
          if (y >= other.top + other.h) break;
          y = Math.min(y, other.top - item.h);
        }
        if (y < 0) return -1;
      }
    }
    return y;
  }

  /// 写入位置并登记索引。查询与提交分开：只有能放下的条目才备位图。
  /// 底部弹幕记下距底距离，画布高度变化后据此贴住新底边。
  function placeAt(item, y, now) {
    item.top = y;
    if (item.kind === 'bottom') item.bottomGap = Math.max(0, state.height - y - item.h);
    item.born = now;
    item.exitAt =
      item.kind === 'scroll' ? now + ((item.W + item.w) / item.v) * 1000 : now + FIXED_DURATION;
    (item.kind === 'scroll' ? state.items : state.fixed).push(item);
    indexItem(state.buckets, item);
  }

  /// 入队。条目由调用方准备好尺寸与样式快照。
  /// 入队时间必须与 step 的 now 用同一个时钟：渲染线程里 performance.now() 与主线程不同源。
  function push(item, at = 0) {
    item.at = Number(at) > 0 ? at : 0;
    if (state.pending.length >= PENDING_LIMIT) {
      state.pending.shift();
      state.dropped += 1;
      record(outcomes, false);
    }
    // 顶部/底部弹幕插到滚动弹幕前面，优先上屏。
    if (item.kind === 'scroll') {
      state.pending.push(item);
    } else {
      const at = state.pending.findIndex((queued) => queued.kind === 'scroll');
      if (at < 0) state.pending.push(item);
      else state.pending.splice(at, 0, item);
    }
  }

  function prune(now, force = false) {
    if (!force && now - state.lastPrune < PRUNE_INTERVAL) return;
    state.lastPrune = now;
    const before = state.items.length + state.fixed.length;
    compact(state.items, (item) => item.exitAt > now);
    compact(state.fixed, (item) => item.exitAt > now);
    const removed = before - (state.items.length + state.fixed.length);
    if (removed) {
      state.pruned += removed;
      reindex();
    }
  }

  /**
   * 推进一步：丢弃超时条目，先找轨道再备位图，放得下的立即上屏。
   * 放不下的条目不占本帧额度，后续条目仍能当帧上屏。
   * @param {number} now 单调时钟，毫秒
   * @param {(item: object) => boolean} prepare 返回条目是否可以上屏（位图已就绪）
   */
  function step(now, prepare) {
    prune(now);
    if (!state.pending.length) return;
    let write = 0;
    let budget = DRAIN_PER_FRAME;
    let misses = 0;
    for (let i = 0; i < state.pending.length; i += 1) {
      const item = state.pending[i];
      if (!item.at) item.at = now;
      if (now - item.at > state.maxWait) {
        state.dropped += 1;
        record(outcomes, false);
        continue;
      }
      if (budget > 0) {
        if (item.kind === 'scroll') {
          item.W = state.width;
          item.v = speedFor(item);
        }
        const y = item.kind === 'scroll' ? findScrollLane(item, now) : findFixedY(item, now);
        if (y >= 0) {
          if (prepare(item)) {
            budget -= 1;
            placeAt(item, y, now);
            state.sent += 1;
            record(latencies, now - item.at);
            record(outcomes, true);
            misses = 0;
            continue;
          }
          misses += 1;
          // 后面的条目同样备不出位图：剩余条目原样留队，下一帧再试。
          if (misses >= PREPARE_MISS_LIMIT) {
            state.pending.copyWithin(write, i);
            state.pending.length = write + (state.pending.length - i);
            return;
          }
        }
      }
      state.pending[write++] = item;
    }
    state.pending.length = write;
  }

  /// 暂停一条弹幕（鼠标悬停），位置停在当前时刻。
  /// 离场时间置为无穷：冻结期间这条一直占着轨道，后续弹幕不会撞上来。
  function freeze(item, now) {
    if (item.frozenAt) return;
    item.frozenAt = now;
    item.frozenExitAt = item.exitAt;
    item.exitAt = Infinity;
  }

  /// 恢复：出生时间与离场时间一起后移暂停时长，位置连续。
  /// 固定弹幕的离场时间是 born + 固定时长，不能按滚动行程重算。
  function unfreeze(item, now) {
    if (!item.frozenAt) return;
    const delta = now - item.frozenAt;
    item.born += delta;
    const base = Number.isFinite(item.frozenExitAt)
      ? item.frozenExitAt
      : item.born + (item.kind === 'scroll' ? ((item.W + item.w) / item.v) * 1000 : FIXED_DURATION);
    item.exitAt = base + delta;
    item.frozenAt = 0;
    item.frozenExitAt = 0;
  }

  /// 画布宽度变化后重算屏上滚动弹幕的行程。
  /// 左边界留在新画布内（含部分可见）的条目保持当前 x；完全落到新右边界之外的
  /// 条目退回队列，从右边界重新进入——它们本来就不可见，留着只会占轨道挡住新弹幕。
  function rescaleWidth(now) {
    const W = state.width;
    let queued = 0;
    let write = 0;
    for (const item of state.items) {
      if (item.exitAt <= now || item.W === W) {
        state.items[write++] = item;
        continue;
      }
      const at = item.frozenAt || now;
      const x = item.W - (item.v * (at - item.born)) / 1000;
      if (x >= W) {
        requeue(item);
        queued += 1;
        continue;
      }
      item.W = W;
      item.v = speedFor(item);
      item.born = at - ((W - x) / item.v) * 1000;
      const exitAt = item.born + ((W + item.w) / item.v) * 1000;
      if (item.frozenAt) {
        item.frozenExitAt = exitAt;
        item.exitAt = Infinity;
      } else {
        item.exitAt = exitAt;
      }
      state.items[write++] = item;
    }
    state.items.length = write;
    // 退回的条目还挂在旧分桶里，重建索引把它们摘掉。
    if (queued) reindex();
  }

  /// 位图四周留描边余量，命中框按 padCss 外扩。
  function contains(item, left, x, y) {
    const pad = item.tex?.padCss || 0;
    return x >= left - pad && x <= left + item.w + pad
      && y >= item.top - pad && y <= item.top + item.h + pad;
  }

  /// 命中检测：返回坐标下最上层的一条弹幕。
  function hitTest(x, y, now) {
    for (let i = state.fixed.length - 1; i >= 0; i -= 1) {
      const item = state.fixed[i];
      if (item.exitAt <= now) continue;
      if (contains(item, (state.width - item.w) / 2, x, y)) return item;
    }
    for (let i = state.items.length - 1; i >= 0; i -= 1) {
      const item = state.items[i];
      if (item.exitAt <= now) continue;
      const left = item.W - (item.v * (((item.frozenAt || now) - item.born))) / 1000;
      if (contains(item, left, x, y)) return item;
    }
    return null;
  }

  /// 最近时间窗的上屏延迟分布。排序只在查询时做，样本数组保持插入顺序。
  function latencyStats() {
    pruneSamples(latencies);
    if (!latencies.length) return { p50: 0, p95: 0, max: 0, samples: 0 };
    const sorted = latencies.map((entry) => entry.value).sort((a, b) => a - b);
    const at = (q) => Math.round(sorted[Math.floor(q * (sorted.length - 1))]);
    return { p50: at(0.5), p95: at(0.95), max: at(1), samples: sorted.length };
  }

  /// 最近时间窗的丢弃率。无样本时返回 0，不拿历史数据下结论。
  function recentDropRate() {
    pruneSamples(outcomes);
    if (!outcomes.length) return 0;
    let dropped = 0;
    for (const entry of outcomes) if (!entry.value) dropped += 1;
    return dropped / outcomes.length;
  }

  function clear() {
    state.items.length = 0;
    state.fixed.length = 0;
    state.pending.length = 0;
    for (const bucket of state.buckets) bucket.length = 0;
  }

  return {
    state,
    congestionWindowMs: CONGESTION_WINDOW_MS,
    configure,
    push,
    step,
    latencyStats,
    recentDropRate,
    prune,
    reindex,
    rescaleWidth,
    hitTest,
    freeze,
    unfreeze,
    clear,
    get items() {
      return state.items;
    },
    get fixed() {
      return state.fixed;
    },
    get pending() {
      return state.pending;
    },
    get sent() {
      return state.sent;
    },
    get dropped() {
      return state.dropped;
    },
    get pruned() {
      return state.pruned;
    },
  };
}
