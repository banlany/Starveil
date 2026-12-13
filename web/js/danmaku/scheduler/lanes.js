// 轨道分桶与避让：按真实像素区间判定，不建虚拟轨道。
// 跨行弹幕登记到它覆盖的每个桶；桶数覆盖 max(regionH, H)，底部固定弹幕贴在画布底边。
// 候选轨道按整数槽索引 i 生成 y = i * pitch，自上而下取第一条能安全放下的；
// 桶仍按 slotH 切，pitch 大于 slotH 时中间的空桶自然为空，查询按真实像素区间取。

/// 长弹幕附加速度：宽度达到画布这个比例时加到上限。
const LENGTH_FULL_RATIO = 0.6;

/// 长弹幕附加速度上限：最多快 20%，避免长弹幕占屏过久又不至于速度差异明显。
const LENGTH_GAIN = 0.2;

export function createLanes(state) {
  // 相交查询复用同一个数组与递增标记，避免每次判定分配 Set。
  const scratch = [];
  let mark = 0;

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
    const lanes = Math.floor(maxY / state.pitch) + 1;
    for (let i = 0; i < lanes; i += 1) {
      const y = i * state.pitch;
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
    const lanes = Math.max(1, Math.floor(base / state.pitch) + 1);
    let y = -1;
    if (item.kind === 'top') {
      for (let i = 0; i < lanes; i += 1) {
        const top = i * state.pitch;
        if (top + item.h > base) break;
        if (!occupied(top, item.h, now, item)) {
          y = top;
          break;
        }
      }
    } else {
      for (let i = 0; i < lanes; i += 1) {
        const top = base - item.h - i * state.pitch;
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

  /// 速度档位给的是固定像素/秒，与画布宽度无关；长弹幕最多快 20%。
  /// 再按实测出帧频率量化到「每帧整数像素」，消除高刷屏上 round 抖动导致的集体发顿。
  /// 固定档位像素/秒，长弹幕最多快 20%。渲染端用亚像素坐标，
  /// 不再把速度对齐到整数像素——那会在高刷屏上把相邻档位压到同一整数速度。
  function speedFor(item) {
    const width = Math.max(1, state.width);
    const gain = LENGTH_GAIN * Math.min(1, item.w / (LENGTH_FULL_RATIO * width));
    return state.baseSpeed * (1 + gain);
  }

  return { reindex, indexItem, findScrollLane, findFixedY, speedFor };
}
