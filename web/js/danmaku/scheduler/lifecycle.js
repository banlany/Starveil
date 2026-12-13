// 生命周期：上屏定位（born / exitAt）、暂停与恢复、过期回收、尺寸变化重排。
// 轨道间距是 pitch，不压缩；只改位置与索引，不重建位图。

/// 固定弹幕的显示时长。
const FIXED_DURATION = 4200;

/// 回收过期弹幕的间隔。
const PRUNE_INTERVAL = 500;

/// 原地压缩：保留 keep 为真的元素，不新建数组。
function compact(list, keep) {
  let write = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (keep(list[i])) list[write++] = list[i];
  }
  list.length = write;
}

export function createLifecycle(state, { lanes, requeue }) {
  /// 画布尺寸变化后重算屏上弹幕的纵向位置，轨道间距是 pitch，不压缩：
  /// 滚动弹幕按新显示区域算最大轨道，超出上界的退回队列重新排队；
  /// 底部弹幕贴住新底边，画布装不下的结束显示；顶部弹幕不动。
  function rescaleHeight(prevHeight, prevRegion) {
    if (state.regionH !== prevRegion && prevRegion > 0 && state.regionH >= state.pitch) {
      let write = 0;
      for (const item of state.items) {
        const limit = Math.floor((state.regionH - item.h) / state.pitch) * state.pitch;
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

  /// 写入位置并登记索引。查询与提交分开：只有能放下的条目才备位图。
  /// 底部弹幕记下距底距离，画布高度变化后据此贴住新底边。
  function placeAt(item, y, now) {
    item.top = y;
    if (item.kind === 'bottom') item.bottomGap = Math.max(0, state.height - y - item.h);
    item.born = now;
    item.exitAt =
      item.kind === 'scroll' ? now + ((item.W + item.w) / item.v) * 1000 : now + FIXED_DURATION;
    (item.kind === 'scroll' ? state.items : state.fixed).push(item);
    lanes.indexItem(state.buckets, item);
  }

  /// 回收过期弹幕，有回收时重建分桶。
  function prune(now, force = false) {
    if (!force && now - state.lastPrune < PRUNE_INTERVAL) return;
    state.lastPrune = now;
    const before = state.items.length + state.fixed.length;
    compact(state.items, (item) => item.exitAt > now);
    compact(state.fixed, (item) => item.exitAt > now);
    const removed = before - (state.items.length + state.fixed.length);
    if (removed) {
      state.pruned += removed;
      lanes.reindex();
    }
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
      item.v = lanes.speedFor(item);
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
    if (queued) lanes.reindex();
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

  return { rescaleHeight, rescaleWidth, placeAt, prune, freeze, unfreeze, hitTest };
}
