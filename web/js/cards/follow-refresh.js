// 刷新关注列表的直播状态：整批交给后端并发拉取，结果一次落盘。
// 关注页的刷新按钮、下拉刷新、进入页面与启动时刷新共用这一份。
import { api } from '../data/api/index.js';
import { followKey, loadFollow, saveFollow, state } from '../data/store/index.js';

/// 同一时刻只跑一批：启动刷新与进入刷新经常重叠，重复请求没有意义。
let inflight = null;

/**
 * 刷新全部关注主播的直播状态。完成后广播 `starveil:follow-updated`，
 * 已挂载的关注页据此就地更新卡片；未挂载时下次渲染直接读到新数据。
 * 没拿到结果的条目（探测失败）状态改为未确认：`checked_at` 清 0、`live` 置 false，其余资料保留。
 * @param {object} options
 * @param {number} [options.threads] 并发数，省略时取设置
 * @returns {Promise<{updated: number, failed: number}>} 刷新成功数 / 未确认数；全部探测失败时抛出错误
 */
export function refreshFollowStatus(options = {}) {
  if (!inflight) {
    inflight = run(options).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

/// 是否有一批状态刷新在途：关注页用它决定进页时先给骨架还是直接画缓存。
export function isFollowRefreshing() {
  return Boolean(inflight);
}

async function run({ threads } = {}) {
  const list = loadFollow();
  if (!list.length) return { updated: 0, failed: 0 };
  // 并发数取设置里的「更新线程数」，0/未设置时按 4 跑。
  const limit = Math.max(1, Math.min(8, Number(threads ?? state.settings.follow?.threads) || 4));
  let details = [];
  let probeError = null;
  try {
    details = await api.probeRooms(list, limit);
  } catch (error) {
    probeError = error;
  }
  const byKey = new Map(list.map((item) => [followKey(item.platform, item.room_id), item]));
  const patches = new Map();
  const checkedAt = Date.now();
  for (const detail of details) {
    const key = followKey(detail.platform, detail.room_id);
    const previous = byKey.get(key);
    if (!previous) continue;
    patches.set(key, {
      live: Boolean(detail.live),
      checked_at: checkedAt,
      title: detail.title || previous.title || '',
      user_name: detail.user_name || previous.user_name || '',
      avatar: detail.avatar || previous.avatar || '',
      cover: detail.cover || previous.cover || '',
      online: Number(detail.online) || 0,
    });
  }
  const updated = patches.size;
  // 拉取期间关注列表可能被改动：按 key 套用，只更新还在列表里的。
  let failed = 0;
  const current = loadFollow();
  for (const item of current) {
    const key = followKey(item.platform, item.room_id);
    if (patches.has(key)) continue;
    patches.set(key, { live: false, checked_at: 0 });
    failed += 1;
  }
  saveFollow(current.map((item) => {
    const patch = patches.get(followKey(item.platform, item.room_id));
    return patch ? { ...item, ...patch } : item;
  }));
  window.dispatchEvent(new CustomEvent('starveil:follow-updated', { detail: { updated } }));
  if (probeError) throw probeError;
  return { updated, failed };
}
