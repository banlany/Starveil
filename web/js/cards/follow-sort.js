// 关注列表排序：直播中 → 特别关注 → 观看指数 → 最近访问 → 昵称。
// 指数取自本机在设置窗口内的观看记录，一批排序只读一次统计。
import { followActivity, followKey, followStatusOf, state } from '../data/store/index.js';

/// 返回一个排序函数，统计缓存跟着这份返回的函数走。
export function followSorter() {
  let activity;
  return (list) =>
    list.slice().sort((a, b) => {
      const liveA = followStatusOf(a) === 'live';
      const liveB = followStatusOf(b) === 'live';
      if (liveA !== liveB) return liveA ? -1 : 1;
      if (Boolean(a.starred) !== Boolean(b.starred)) return a.starred ? -1 : 1;
      if (activity === undefined) {
        activity = followActivity(Number(state.settings?.follow?.sortWindow ?? 7) || 0);
      }
      const score = (item) => activity.get(followKey(item.platform, item.room_id))?.score || 0;
      const diff = score(b) - score(a);
      if (diff) return diff;
      const visit = (Number(b.lastVisit) || 0) - (Number(a.lastVisit) || 0);
      if (visit) return visit;
      return String(a.user_name || '').localeCompare(String(b.user_name || ''), 'zh-CN');
    });
}
