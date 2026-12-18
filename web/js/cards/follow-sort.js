// 关注列表排序：直播中 → 特别关注 → 观看指数 → 最近访问 → 昵称。
// 指数取自本机在设置窗口内的观看记录，排序前从统计文件读一次。
import { followActivity, followKey, followStatusOf, state } from '../data/store/index.js';

/// 返回一个排序函数，观看指数跟着这份返回的函数走。
export async function followSorter() {
  let activity = new Map();
  try {
    activity = await followActivity(Number(state.settings?.follow?.sortWindow ?? 7) || 0);
  } catch {
    /* 统计读不到时按无观看指数排序 */
  }
  return (list) =>
    list.slice().sort((a, b) => {
      const liveA = followStatusOf(a) === 'live';
      const liveB = followStatusOf(b) === 'live';
      if (liveA !== liveB) return liveA ? -1 : 1;
      if (Boolean(a.starred) !== Boolean(b.starred)) return a.starred ? -1 : 1;
      const score = (item) => activity.get(followKey(item.platform, item.room_id))?.score || 0;
      const diff = score(b) - score(a);
      if (diff) return diff;
      const visit = (Number(b.lastVisit) || 0) - (Number(a.lastVisit) || 0);
      if (visit) return visit;
      return String(a.user_name || '').localeCompare(String(b.user_name || ''), 'zh-CN');
    });
}
