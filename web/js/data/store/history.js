// 观看记录：最近进过的直播间，按时间倒序，一个房间一条，不设条数上限。
// 桌面与安卓存 Rust 的 SQLite（stats.db 的 history 表）；浏览器演示模式退回 localStorage。
import { api, canonicalImage, normalizePlatform } from '../api/index.js';
import { hasBackend } from '../api/bridge.js';
import { localDeviceId } from '../device.js';
import { state } from './state.js';
import { followKey } from './follow.js';
import { bumpStatsVisit } from './stats.js';

const HISTORY_KEY = 'starveil.history.v2';

/// 旧版本存在 localStorage 的记录，首次启动时迁入数据库；演示模式继续用它。
function readLegacy() {
  try {
    const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(list) ? list.filter((item) => item && typeof item === 'object') : [];
  } catch {
    return [];
  }
}

function normalizeLegacy(item) {
  return {
    platform: normalizePlatform(item.platform),
    room_id: String(item.room_id ?? ''),
    title: item.title || '',
    user_name: item.user_name || '',
    avatar: canonicalImage(item.avatar || ''),
    cover: canonicalImage(item.cover || ''),
    online: Number(item.online) || 0,
    area: item.area || '',
    device: item.device || '',
    watched_at: Number(item.watched_at) || 0,
  };
}

/// 启动时调用：把旧 localStorage 记录迁入数据库并载入内存列表；失败不阻塞启动。
export async function initHistory() {
  const legacy = readLegacy();
  if (!hasBackend()) {
    state.history = legacy;
    return state.history;
  }
  if (legacy.length) {
    try {
      await api.historyMerge(legacy.map(normalizeLegacy).filter((item) => item.platform && item.room_id), false);
      localStorage.removeItem(HISTORY_KEY);
    } catch {
      /* 迁移失败保留旧键，下次启动再迁 */
    }
  }
  try {
    state.history = await api.historyLoad();
  } catch {
    state.history = legacy;
  }
  return state.history;
}

export function recordHistory(room) {
  const entry = {
    platform: room.platform,
    room_id: String(room.room_id ?? ''),
    title: room.title || '',
    user_name: room.user_name || '',
    avatar: canonicalImage(room.avatar || ''),
    cover: canonicalImage(room.cover || ''),
    online: Number(room.online) || 0,
    area: room.area || '',
    // 设备 id 跟着记录走：同步到对端后，统计里能分开两台设备的数据。
    device: localDeviceId(),
    watched_at: Date.now(),
  };
  const key = followKey(entry.platform, entry.room_id);
  state.history = [entry, ...state.history.filter((item) => followKey(item.platform, item.room_id) !== key)];
  if (hasBackend()) {
    api.historyRecord(entry).catch(() => {});
  } else {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history));
  }
  // 进房同时累加统计里的「点进次数」，两处数据保持一致。
  bumpStatsVisit(room);
}

/// 合并导入的观看记录：同一房间保留最近一条，较旧的一条只补空字段；`replace` 为真时整份替换。
export async function mergeHistory(list, options = {}) {
  if (!hasBackend()) return 0;
  const entries = Array.isArray(list) ? list : [];
  const count = await api.historyMerge(entries, options.replace === true);
  state.history = await api.historyLoad().catch(() => state.history);
  return count;
}

/// 从数据库重新载入观看记录到内存（清理旧数据后同步界面）。
export async function reloadHistory() {
  if (!hasBackend()) return state.history;
  state.history = await api.historyLoad().catch(() => state.history);
  return state.history;
}

export async function clearHistory() {
  state.history = [];
  if (!hasBackend()) {
    localStorage.removeItem(HISTORY_KEY);
    return;
  }
  try {
    await api.historyClear();
  } catch {
    // 清空失败时把列表恢复回来，避免界面与数据库不一致。
    state.history = await api.historyLoad().catch(() => state.history);
  }
}
