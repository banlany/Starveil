// 关注列表排序：直播中 → 特别关注 → 观看指数 → 最近访问 → 昵称。
// 指数取自本机在设置窗口内的观看记录，排序前从统计文件读一次。
import { followActivity, followKey, followStatusOf, state } from '../data/store/index.js';

const sortWindow = () => Number(state.settings?.follow?.sortWindow ?? 7) || 0;

function sorterWith(activity) {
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

// 上次读到的观看指数：同步排序先按它排，随后再异步更新。
let cached = null;

/// 同步取排序函数，不读统计文件；供列表先画出来，避免等异步返回时空白一帧。
export function followSorterSync() {
  const days = sortWindow();
  return sorterWith(cached?.days === days ? cached.activity : new Map());
}

/// 返回一个排序函数，观看指数跟着这份返回的函数走。
export async function followSorter() {
  const days = sortWindow();
  let activity = new Map();
  try {
    activity = await followActivity(days);
  } catch {
    /* 统计读不到时按无观看指数排序 */
  }
  cached = { days, activity };
  return sorterWith(activity);
}
