// 观看统计：读写与计算都在 Rust 的 SQLite（stats.db），前端只传参并整理展示字段。
import { api, canonicalImage } from '../api/index.js';
import { emptyStats } from '../api/stats.js';
import { deviceLabel, localDeviceId } from '../device.js';

/// 本地时区的「日」键，不能用 toISOString（那是 UTC，跨时区会把凌晨的观看算到前一天）。
/// 屏蔽日期也用它，保持同一种写法。
export function dayKey(timestamp = Date.now()) {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export async function loadStats() {
  return (await api.statsLoad()) || emptyStats();
}

/// 进房一次：点进次数 +1（按天也记一份）。
export async function bumpStatsVisit(room) {
  if (!room?.platform || !room?.room_id) return;
  try {
    await api.statsBumpVisit(
      room.platform,
      String(room.room_id),
      room.user_name || '',
      canonicalImage(room.avatar || ''),
      canonicalImage(room.cover || ''),
      room.area || '',
      localDeviceId()
    );
  } catch {
    /* 统计写入失败不影响看播 */
  }
}

/// 累加一次观看时长（毫秒）。不足 1 秒的碎片不计，避免心跳把噪声写进统计。
export async function addWatchTime(platform, roomId, ms) {
  const value = Math.round(Number(ms) || 0);
  if (!platform || !roomId || value < 1000) return;
  try {
    await api.statsAddWatchTime(platform, String(roomId), value, localDeviceId());
  } catch {
    /* 同上 */
  }
}

export async function clearStats() {
  try {
    await api.statsClear();
  } catch {
    /* 清空失败时保留原统计 */
  }
}

export const STATS_RANGES = [
  { value: 'today', label: '今天' },
  { value: 'week', label: '本周' },
  { value: 'month', label: '本月' },
  { value: 'year', label: '今年' },
  { value: 'all', label: '全部' },
];

/// 统计页一次取回：范围聚合、设备清单与筛选后仍有效的设备。
export async function statsView(range = 'all', deviceIds = []) {
  const local = localDeviceId();
  const fallback = {
    range,
    start: 0,
    totalMs: 0,
    totalVisits: 0,
    activeDays: 0,
    rooms: [],
    devices: [{ id: local, name: deviceLabel(local), ms: 0, visits: 0 }],
    deviceIds: [],
  };
  let data;
  try {
    data = await api.statsView(range, deviceIds, local);
  } catch {
    return fallback;
  }
  if (!data) return fallback;
  return {
    range: data.range,
    start: data.start,
    totalMs: data.total_ms,
    totalVisits: data.total_visits,
    activeDays: data.active_days,
    rooms: Array.isArray(data.rooms) ? data.rooms : [],
    devices: (data.devices || []).map((item) => ({
      id: item.id,
      name: deviceLabel(item.id),
      ms: item.ms,
      visits: item.visits,
    })),
    deviceIds: Array.isArray(data.device_ids) ? data.device_ids : [],
  };
}

/// 最近 `days` 天每个房间的活动指数，只算本机设备；`days <= 0` 表示全部记录。
export async function followActivity(days = 7) {
  const raw = await api.statsFollowActivity(Number(days) || 0, localDeviceId());
  return new Map(Object.entries(raw || {}));
}

/// 导入/同步观看统计：按房间、按天取大值；`replace` 为 true 时整份替换本机那份。
export async function mergeStats(stats, options = {}) {
  if (!stats || typeof stats !== 'object' || !stats.rooms || typeof stats.rooms !== 'object') {
    return 0;
  }
  return api.statsMerge(stats, options.replace === true);
}
