// 弹幕调度：队列、轨道避让、速度、回收。
// 不依赖 DOM 与 canvas，主线程与 Worker 共用。

import { LINE_HEIGHT_RATIO, QUEUE_WAIT_DEFAULT, QUEUE_WAIT_MIN } from './config.js';

/// 长弹幕附加速度：宽度达到画布这个比例时加到上限。
const LENGTH_FULL_RATIO = 0.6;

/// 长弹幕附加速度上限：最多快 20%，避免长弹幕占屏过久又不至于速度差异明显。
const LENGTH_GAIN = 0.2;

/// 实测出帧频率的 EMA 平滑系数；有效帧间隔范围（毫秒）。
const FPS_SMOOTH = 0.1;
const FPS_MIN_GAP = 4;
const FPS_MAX_GAP = 100;

/// 每帧最多尝试分配的条数。
const DRAIN_PER_FRAME = 40;

/// 待发队列上限，超出丢最旧。
const PENDING_LIMIT = 500;

/// 回收过期弹幕的间隔。
const PRUNE_INTERVAL = 500;

/// 上屏延迟样本数：只留最近若干条，避免长房间统计无限增长。
const LATENCY_SAMPLES = 256;

/// 上屏结果样本数。丢弃率必须看最近窗口，累计值会被开播初期的丢失长期污染。
const OUTCOME_SAMPLES = 256;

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
  const latencies = [];
  // 最近若干条的上屏结果：true 成功、false 丢弃。滚动窗口，旧局不影响当前判断。
  const outcomes = [];

  const state = {
    width: 0,
    height: 0,
    slotH: 30,
    regionH: 0,
    minSpace: 26,
    baseSpeed: 240, // CSS 像素/秒，来自档位表，与屏幕宽度无关
    emitFps: 60, // 实测的弹幕层出帧频率，用于把速度量化到每帧整数像素
    lastStepAt: 0,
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
  /// 字号变化时调用：只重建索引，不动任何弹幕的位置。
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
    if (state.slotH !== prevSlot || state.regionH !== prevRegion || state.height !== prevHeight) reindex();
  }

  /// 速度档位给的是固定像素/秒，与画布宽度无关；长弹幕最多快 20%。
  /// 再按实测出帧频率量化到「每帧整数像素」，消除高刷屏上 round 抖动导致的集体发顿。
  function speedFor(item) {
    const width = Math.max(1, state.width);
    const base = state.baseSpeed;
    const fps = state.emitFps;
    // 只量化基准速度。若把「基准×加速」整体量化，160 与 160×1.2 会被 round 到
    // 同一个整数档（60fps 下都落在 180px/s），长弹幕加速就被抹平了。
    const baseQ = Math.max(fps, Math.round(base / fps) * fps);
    const baseFinal = Math.abs(baseQ - base) <= base * 0.15 ? baseQ : base;
    const gain = LENGTH_GAIN * Math.min(1, item.w / (LENGTH_FULL_RATIO * width));
    return baseFinal * (1 + gain);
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

  /// 滚动弹幕入轨：自上而下找第一条能安全放下的轨道。
  /// 前车还在跑但安全距离够时仍复用该轨道，稀疏时几条弹幕聚在纵向一小块；
  /// 只有靠前轨道都会撞车才顺延到下一轨，密集时自然铺开。
  function placeScroll(item, now) {
    const maxY = state.regionH - item.h;
    if (maxY < 0) return false;
    const lanes = Math.floor(maxY / state.slotH) + 1;
    for (let i = 0; i < lanes; i += 1) {
      const y = i * state.slotH;
      if (!canPlace(item, y, now)) continue;
      item.top = y;
      item.born = now;
      item.exitAt = now + ((item.W + item.w) / item.v) * 1000;
      state.items.push(item);
      indexItem(state.buckets, item);
      return true;
    }
    return false;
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
  /// 顶部弹幕限制在显示区域内；底部弹幕贴画布底边，不受显示区域与行数限制，
  /// 否则只开两行时底部弹幕会跑到画面顶上。
  /// 没有空档时按同类堆叠，宁可压住滚动弹幕也不丢这条。
  function placeFixed(item, now) {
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
        if (y + item.h > base) return false;
      } else {
        y = base - item.h;
        for (let i = same.length - 1; i >= 0; i -= 1) {
          const other = same[i];
          if (y >= other.top + other.h) break;
          y = Math.min(y, other.top - item.h);
        }
        if (y < 0) return false;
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
      outcomes.push(false);
      if (outcomes.length > OUTCOME_SAMPLES) outcomes.shift();
    }
    // 顶部/底部弹幕插到滚动弹幕前面：每帧只准备有限张位图，排在队尾要等到超时才上屏。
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
   * 推进一步：丢弃超时条目，为就绪的条目分配轨道。
   * @param {number} now 单调时钟，毫秒
   * @param {(item: object) => boolean} prepare 返回条目是否可以上屏（位图已就绪）
   */
  function step(now, prepare) {
    // 实测弹幕层出帧频率：速度量化要靠它对齐到每帧整数像素。
    // 停帧恢复后的超大间隔直接丢弃，不让它污染估计。
    if (state.lastStepAt > 0) {
      const gap = now - state.lastStepAt;
      if (gap >= FPS_MIN_GAP && gap <= FPS_MAX_GAP) {
        const measured = 1000 / gap;
        state.emitFps = Math.min(240, Math.max(20,
          state.emitFps * (1 - FPS_SMOOTH) + measured * FPS_SMOOTH));
      }
    }
    state.lastStepAt = now;
    prune(now);
    if (!state.pending.length) return;
    let write = 0;
    let budget = DRAIN_PER_FRAME;
    for (let i = 0; i < state.pending.length; i += 1) {
      const item = state.pending[i];
      if (!item.at) item.at = now;
      if (now - item.at > state.maxWait) {
        state.dropped += 1;
        outcomes.push(false);
        if (outcomes.length > OUTCOME_SAMPLES) outcomes.shift();
        continue;
      }
      if (budget > 0 && prepare(item)) {
        budget -= 1;
        item.W = state.width;
        item.v = speedFor(item);
        const placed = item.kind === 'scroll' ? placeScroll(item, now) : placeFixed(item, now);
        if (placed) {
          state.sent += 1;
          latencies.push(now - item.at);
          if (latencies.length > LATENCY_SAMPLES) latencies.shift();
          outcomes.push(true);
          if (outcomes.length > OUTCOME_SAMPLES) outcomes.shift();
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

  /// 画布宽度变化后重算屏上滚动弹幕的行程，当前 x 保持连续。
  function rescaleWidth(now) {
    const W = state.width;
    for (const item of state.items) {
      if (item.W === W || (!item.frozenAt && item.exitAt <= now)) continue;
      const at = item.frozenAt || now;
      const x = item.W - (item.v * (at - item.born)) / 1000;
      item.W = W;
      item.v = speedFor(item);
      const travelled = Math.max(0, ((W - x) / item.v) * 1000);
      item.born = at - travelled;
      const exitAt = item.born + ((W + item.w) / item.v) * 1000;
      if (item.frozenAt) {
        item.frozenExitAt = exitAt;
        item.exitAt = Infinity;
      } else {
        item.exitAt = exitAt;
      }
    }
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

  /// 上屏延迟分布。排序只在查询时做，样本数组保持插入顺序。
  function latencyStats() {
    if (!latencies.length) return { p50: 0, p95: 0, max: 0 };
    const sorted = [...latencies].sort((a, b) => a - b);
    const at = (q) => Math.round(sorted[Math.floor(q * (sorted.length - 1))]);
    return { p50: at(0.5), p95: at(0.95), max: at(1) };
  }

  /// 最近窗口的丢弃率。无样本时返回 0，不拿历史数据下结论。
  function recentDropRate() {
    if (!outcomes.length) return 0;
    let dropped = 0;
    for (const ok of outcomes) if (!ok) dropped += 1;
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
