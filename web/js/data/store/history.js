// 观看记录：最近进过的直播间，按时间倒序，上限 HISTORY_LIMIT。
import { canonicalImage } from '../api/index.js';
import { localDeviceId } from '../device.js';
import { state } from './state.js';
import { followKey } from './follow.js';
import { bumpStatsVisit } from './stats.js';

const HISTORY_KEY = 'simple-live.history.v2';

/// 观看记录上限；导入 dart profile 时历史可能超过一千条。
export const HISTORY_LIMIT = 2000;

export function loadHistory() {
  try {
    const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function recordHistory(room) {
  const list = loadHistory();
  const key = followKey(room.platform, room.room_id);
  const filtered = list.filter((item) => followKey(item.platform, item.room_id) !== key);
  filtered.unshift({
    platform: room.platform,
    room_id: String(room.room_id),
    title: room.title || '',
    user_name: room.user_name || '',
    cover: canonicalImage(room.cover || ''),
    online: Number(room.online) || 0,
    area: room.area || '',
    // 设备 id 跟着记录走：同步到对端后，统计里能分开两台设备的数据。
    device: localDeviceId(),
    watched_at: Date.now(),
  });
  state.history = filtered.slice(0, HISTORY_LIMIT);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history));
  // 进房同时累加统计里的「点进次数」，两处数据保持一致。
  bumpStatsVisit(room);
}

export function saveHistory(list) {
  state.history = (Array.isArray(list) ? list : []).slice(0, HISTORY_LIMIT);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history));
  return state.history;
}

export function clearHistory() {
  state.history = [];
  localStorage.removeItem(HISTORY_KEY);
}
