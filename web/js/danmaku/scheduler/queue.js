// 待上屏队列：入队、退回队列与排队上限。
// 顶部/底部弹幕插到滚动弹幕前面优先上屏；队列满时丢最旧，不突破上限。

/// 待发队列上限，超出丢最旧。
const PENDING_LIMIT = 500;

export function createQueue(state, { recordOutcome }) {
  /// 入队。条目由调用方准备好尺寸与样式快照。
  /// 入队时间必须与 step 的 now 用同一个时钟：渲染线程里 performance.now() 与主线程不同源。
  function push(item, at = 0) {
    item.at = Number(at) > 0 ? at : 0;
    if (state.pending.length >= PENDING_LIMIT) {
      state.pending.shift();
      state.dropped += 1;
      recordOutcome(false);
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
      recordOutcome(false);
      return;
    }
    const at = state.pending.findIndex((queued) => queued.kind === 'scroll');
    if (at < 0) state.pending.push(item);
    else state.pending.splice(at, 0, item);
  }

  return { push, requeue };
}
