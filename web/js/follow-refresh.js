// 刷新关注列表的直播状态：整批交给后端并发拉取，结果一次落盘。
// 关注页的刷新按钮、下拉刷新与启动时刷新共用这一份。
import { api } from './api.js';
import { followKey, loadFollow, saveFollow, state } from './store.js';

/// 返回拿到新状态的主播数量。
export async function refreshFollowStatus({ threads } = {}) {
  const list = loadFollow();
  if (!list.length) return 0;
  // 并发数取设置里的「更新线程数」，0/未设置时按 4 跑。
  const limit = Math.max(1, Math.min(8, Number(threads ?? state.settings.follow?.threads) || 4));
  let details = [];
  try {
    details = await api.probeRooms(list, limit);
  } catch (error) {
    console.warn('刷新关注状态失败', error);
    return 0;
  }
  if (!details.length) return 0;
  const byKey = new Map(list.map((item) => [followKey(item.platform, item.room_id), item]));
  const patches = new Map();
  for (const detail of details) {
    const key = followKey(detail.platform, detail.room_id);
    const previous = byKey.get(key);
    patches.set(key, {
      live: Boolean(detail.live),
      title: detail.title || previous?.title || '',
      user_name: detail.user_name || previous?.user_name || '',
      avatar: detail.avatar || previous?.avatar || '',
      cover: detail.cover || previous?.cover || '',
      online: Number(detail.online) || 0,
    });
  }
  // 拉取期间关注列表可能被改动：按 key 套用，只更新还在列表里的。
  saveFollow(
    loadFollow().map((item) => {
      const patch = patches.get(followKey(item.platform, item.room_id));
      return patch ? { ...item, ...patch } : item;
    })
  );
  return patches.size;
}
