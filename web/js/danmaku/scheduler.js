// 弹幕调度：队列、轨道避让、速度、回收。
// 不依赖 DOM 与 canvas，主线程与 Worker 共用。

import { LINE_HEIGHT_RATIO } from './config.js';

/// 宽度中位数的样本数。
const WIDTH_SAMPLES = 64;

/// 样本不足 8 条时按画布宽的这个比例估算基准宽度。
const WIDTH_FALLBACK_RATIO = 0.3;

/// 长弹幕附加速度：宽度达到画布这个比例时加到上限。
const LENGTH_FULL_RATIO = 0.6;

/// 长弹幕附加速度上限。
const LENGTH_GAIN = 0.35;

/// 每帧最多尝试分配的条数。
const DRAIN_PER_FRAME = 40;

/// 待发队列上限，超出丢最旧。
const PENDING_LIMIT = 500;

/// 回收过期弹幕的间隔。
const PRUNE_INTERVAL = 500;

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
export function createScheduler({ maxWait = 1200 } = {}) {
  const state = {
    width: 0,
    height: 0,
    slotH: 30,
    regionH: 0,
    minSpace: 26,
    duration: 8,
    maxWait,
    items: [],
    fixed: [],
    pending: [],
    buckets: [],
    lastUsed: [],
    widths: [],
    widthRef: 0,
    widthRefDirty: true,
    sent: 0,
    dropped: 0,
    pruned: 0,
    lastPrune: 0,
  };

  function slotCount() {
    return Math.max(1, Math.ceil(state.regionH / state.slotH));
  }

  /// 按当前槽高重建分桶，把活跃弹幕重新登记一遍。
  /// 字号变化时调用：只重建索引，不动任何弹幕的位置。
  /// 固定弹幕（顶部/底部）也登记，滚动弹幕据此避开它们所在的高度。
  function reindex() {
    const slots = slotCount();
    const buckets = new Array(slots);
    for (let i = 0; i < slots; i += 1) buckets[i] = [];
    for (const item of state.items) indexItem(buckets, item);
    for (const item of state.fixed) indexItem(buckets, item);
    state.buckets = buckets;
    if (state.lastUsed.length !== slots) state.lastUsed = new Array(slots).fill(0);
  }

  function indexItem(buckets, item) {
    const from = Math.max(0, Math.floor(item.top / state.slotH));
    const to = Math.min(buckets.length - 1, Math.floor((item.top + item.h - 1) / state.slotH));
    for (let i = from; i <= to; i += 1) buckets[i].push(item);
  }

  function configure(next) {
    const prevSlot = state.slotH;
    const prevRegion = state.regionH;
    if (next.width !== undefined) state.width = next.width;
    if (next.height !== undefined) state.height = next.height;
    if (next.slotH !== undefined) state.slotH = Math.max(8, next.slotH);
    if (next.regionH !== undefined) state.regionH = Math.max(0, next.regionH);
    if (next.minSpace !== undefined) state.minSpace = Math.max(0, next.minSpace);
    if (next.duration !== undefined) state.duration = Math.max(3, Math.min(20, next.duration));
    if (next.maxWait !== undefined) state.maxWait = Math.max(100, next.maxWait);
    if (state.slotH !== prevSlot || state.regionH !== prevRegion) reindex();
  }

  /// 基准宽度取最近宽度样本的中位数，抗单条长弹幕干扰。
  function widthRef() {
    if (!state.widthRefDirty) return state.widthRef;
    const list = state.widths;
    if (list.length < 8) {
      state.widthRef = state.width * WIDTH_FALLBACK_RATIO;
    } else {
      const sorted = [...list].sort((a, b) => a - b);
      state.widthRef = sorted[sorted.length >> 1];
    }
    state.widthRefDirty = false;
    return state.widthRef;
  }

  /// 宽度等于基准宽度的弹幕按设定秒数走完，长弹幕在此基础上加速。
  function speedFor(item) {
    const width = Math.max(1, state.width);
    const base = (width + widthRef()) / state.duration;
    return base * (1 + LENGTH_GAIN * Math.min(1, item.w / (LENGTH_FULL_RATIO * width)));
  }

  /// 收集与 [y0, y1] 垂直相交的活跃弹幕。
  function bucketItems(y0, y1) {
    const out = new Set();
    const from = Math.max(0, Math.floor(y0 / state.slotH));
    const to = Math.min(state.buckets.length - 1, Math.floor((y1 - 1) / state.slotH));
    for (let i = from; i <= to; i += 1) {
      const bucket = state.buckets[i];
      if (!bucket) continue;
      for (const item of bucket) out.add(item);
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

  /// 滚动弹幕入轨：可用槽位里取最久未使用的，避免全堆在顶部。
  function placeScroll(item, now) {
    const maxY = state.regionH - item.h;
    if (maxY < 0) return false;
    let bestY = -1;
    let bestUsed = Infinity;
    for (let y = 0; y <= maxY + 0.5; y += state.slotH) {
      const slot = Math.round(y / state.slotH);
      const used = state.lastUsed[slot] || 0;
      if (used >= bestUsed) continue;
      if (!canPlace(item, y, now)) continue;
      bestY = y;
      bestUsed = used;
      if (!used) break;
    }
    if (bestY < 0) return false;
    item.top = bestY;
    item.born = now;
    item.exitAt = now + ((item.W + item.w) / item.v) * 1000;
    state.items.push(item);
    state.lastUsed[Math.round(bestY / state.slotH)] = now;
    indexItem(state.buckets, item);
    return true;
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

  /// 固定弹幕：先找不与任何弹幕重叠的空档，顶部自上向下、底部自下向上。
  /// 没有空档时按同类堆叠，宁可压住滚动弹幕也不丢这条。
  function placeFixed(item, now) {
    const limit = state.regionH + 0.5;
    let y = -1;
    if (item.kind === 'top') {
      for (let top = 0; top + item.h <= limit; top += state.slotH) {
        if (!occupied(top, item.h, now, item)) {
          y = top;
          break;
        }
      }
    } else {
      for (let top = state.regionH - item.h; top >= -0.5; top -= state.slotH) {
        if (!occupied(top, item.h, now, item)) {
          y = top;
          break;
        }
      }
    }

    if (y < 0) {
      if (item.kind === 'top') {
        y = 0;
        for (const other of state.fixed) {
          if (other.kind !== 'top' || other.exitAt <= now) continue;
          if (y + item.h <= other.top + 0.5) break;
          y = Math.max(y, other.top + other.h);
        }
        if (y + item.h > limit) return false;
      } else {
        y = state.regionH - item.h;
        for (const other of state.fixed) {
          if (other.kind !== 'bottom' || other.exitAt <= now) continue;
          if (y >= other.top + other.h - 0.5) break;
          y = Math.min(y, other.top - item.h);
        }
        if (y < -0.5) return false;
      }
    }

    item.top = y;
    item.born = now;
    item.exitAt = now + FIXED_DURATION;
    state.fixed.push(item);
    indexItem(state.buckets, item);
    return true;
  }

  /// 入队。条目由调用方准备好尺寸与样式快照。
  /// 入队时间必须与 step 的 now 用同一个时钟：渲染线程里 performance.now() 与主线程不同源。
  function push(item, at = 0) {
    item.at = Number(at) > 0 ? at : 0;
    if (state.pending.length >= PENDING_LIMIT) {
      state.pending.shift();
      state.dropped += 1;
    }
    // 顶部/底部弹幕插到滚动弹幕前面：每帧只准备有限张位图，排在队尾要等到超时才上屏。
    if (item.kind === 'scroll') {
      state.pending.push(item);
      state.widths.push(item.w);
      if (state.widths.length > WIDTH_SAMPLES) state.widths.shift();
      state.widthRefDirty = true;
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
   * 推进一步：丢弃超时条目，为就绪的条目分配轨道。
   * @param {number} now 单调时钟，毫秒
   * @param {(item: object) => boolean} prepare 返回条目是否可以上屏（位图已就绪）
   */
  function step(now, prepare) {
    prune(now);
    if (!state.pending.length) return;
    let write = 0;
    let budget = DRAIN_PER_FRAME;
    for (let i = 0; i < state.pending.length; i += 1) {
      const item = state.pending[i];
      if (!item.at) item.at = now;
      if (now - item.at > state.maxWait) {
        state.dropped += 1;
        continue;
      }
      if (budget > 0 && prepare(item)) {
        budget -= 1;
        item.W = state.width;
        item.v = speedFor(item);
        const placed = item.kind === 'scroll' ? placeScroll(item, now) : placeFixed(item, now);
        if (placed) {
          state.sent += 1;
          continue;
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
    item.exitAt = Infinity;
  }

  /// 恢复：把出生时间后移暂停时长，离场时间按新出生时间重算，位置连续。
  function unfreeze(item, now) {
    if (!item.frozenAt) return;
    const delta = now - item.frozenAt;
    item.born += delta;
    item.exitAt = item.born + ((item.W + item.w) / item.v) * 1000;
    item.frozenAt = 0;
  }

  /// 命中检测：返回坐标下最上层的一条弹幕。
  function hitTest(x, y, now) {
    for (let i = state.fixed.length - 1; i >= 0; i -= 1) {
      const item = state.fixed[i];
      if (item.exitAt <= now) continue;
      const left = item.kind === 'scroll' ? 0 : (state.width - item.w) / 2;
      if (x >= left && x <= left + item.w && y >= item.top && y <= item.top + item.h) return item;
    }
    for (let i = state.items.length - 1; i >= 0; i -= 1) {
      const item = state.items[i];
      if (item.exitAt <= now) continue;
      const left = item.W - (item.v * (((item.frozenAt || now) - item.born))) / 1000;
      if (x >= left && x <= left + item.w && y >= item.top && y <= item.top + item.h) return item;
    }
    return null;
  }

  function clear() {
    state.items.length = 0;
    state.fixed.length = 0;
    state.pending.length = 0;
    state.lastUsed.fill(0);
    for (const bucket of state.buckets) bucket.length = 0;
  }

  return {
    state,
    configure,
    push,
    step,
    prune,
    reindex,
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
