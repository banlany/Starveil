// 弹幕调度入口：状态、configure、每帧 step 与对外 API。
// 队列在 queue.js，分桶与避让在 lanes.js，生命周期在 lifecycle.js，统计在 stats.js。
// 不依赖 DOM 与 canvas，主线程与 Worker 共用。

import { LINE_HEIGHT_RATIO, QUEUE_WAIT_DEFAULT, QUEUE_WAIT_MIN } from '../config.js';
import { createQueue } from './queue.js';
import { createLanes } from './lanes.js';
import { createLifecycle } from './lifecycle.js';
import { createStats } from './stats.js';

/// 每帧最多上屏的条数。只统计真正放上轨道的条目，放不下的不占额度。
const DRAIN_PER_FRAME = 40;

/// 连续备不到位图的条目数上限。位图预算按帧计，预算耗尽后同一帧里后面的条目
/// 同样备不出来，继续逐条找轨道只是重复计算，整批留到下一帧。
const PREPARE_MISS_LIMIT = 3;

export function lineHeightFor(fontSize) {
  return Math.max(18, Math.round(fontSize * LINE_HEIGHT_RATIO));
}

/**
 * @param {object} options
 * @param {number} options.maxWait 排队上限（毫秒），超时丢弃
 */
export function createScheduler({ maxWait = QUEUE_WAIT_DEFAULT } = {}) {
  const state = {
    width: 0,
    height: 0,
    slotH: 30,
    // 轨道间距：默认与行高相同；显示区域大于「行数 × 行高」时被摊开成均分间距。
    pitch: 30,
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

  const stats = createStats();
  const lanes = createLanes(state);
  const queue = createQueue(state, { recordOutcome: stats.recordOutcome });
  const lifecycle = createLifecycle(state, { lanes, requeue: queue.requeue });

  function configure(next) {
    const prevSlot = state.slotH;
    const prevPitch = state.pitch;
    const prevRegion = state.regionH;
    const prevHeight = state.height;
    if (next.width !== undefined) state.width = next.width;
    if (next.height !== undefined) state.height = next.height;
    if (next.slotH !== undefined) state.slotH = Math.max(8, next.slotH);
    if (next.pitch !== undefined) state.pitch = Math.max(8, next.pitch);
    if (next.regionH !== undefined) state.regionH = Math.max(0, next.regionH);
    if (next.minSpace !== undefined) state.minSpace = Math.max(0, next.minSpace);
    if (next.baseSpeed !== undefined) state.baseSpeed = Math.max(1, next.baseSpeed);
    if (next.maxWait !== undefined) state.maxWait = Math.max(QUEUE_WAIT_MIN, next.maxWait);
    if (state.height !== prevHeight || state.regionH !== prevRegion) lifecycle.rescaleHeight(prevHeight, prevRegion);
    if (state.slotH !== prevSlot || state.pitch !== prevPitch || state.regionH !== prevRegion || state.height !== prevHeight) {
      lanes.reindex();
    }
  }

  /**
   * 推进一步：丢弃超时条目，先找轨道再备位图，放得下的立即上屏。
   * 放不下的条目不占本帧额度，后续条目仍能当帧上屏。
   * @param {number} now 单调时钟，毫秒
   * @param {(item: object) => boolean} prepare 返回条目是否可以上屏（位图已就绪）
   */
  function step(now, prepare) {
    lifecycle.prune(now);
    if (!state.pending.length) return;
    let write = 0;
    let budget = DRAIN_PER_FRAME;
    let misses = 0;
    for (let i = 0; i < state.pending.length; i += 1) {
      const item = state.pending[i];
      if (!item.at) item.at = now;
      if (now - item.at > state.maxWait) {
        state.dropped += 1;
        stats.recordOutcome(false);
        continue;
      }
      if (budget > 0) {
        if (item.kind === 'scroll') {
          item.W = state.width;
          item.v = lanes.speedFor(item);
        }
        const y = item.kind === 'scroll' ? lanes.findScrollLane(item, now) : lanes.findFixedY(item, now);
        if (y >= 0) {
          if (prepare(item)) {
            budget -= 1;
            lifecycle.placeAt(item, y, now);
            state.sent += 1;
            stats.recordLatency(now - item.at);
            stats.recordOutcome(true);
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

  function clear() {
    state.items.length = 0;
    state.fixed.length = 0;
    state.pending.length = 0;
    for (const bucket of state.buckets) bucket.length = 0;
  }

  return {
    state,
    congestionWindowMs: stats.congestionWindowMs,
    configure,
    push: queue.push,
    step,
    latencyStats: stats.latencyStats,
    recentDropRate: stats.recentDropRate,
    prune: lifecycle.prune,
    reindex: lanes.reindex,
    rescaleWidth: lifecycle.rescaleWidth,
    hitTest: lifecycle.hitTest,
    freeze: lifecycle.freeze,
    unfreeze: lifecycle.unfreeze,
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
