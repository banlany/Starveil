// 观看统计：底层只记按天的累加值，周/月/年由展示层聚合。
import { canonicalImage } from '../api/index.js';
import { deviceLabel, localDeviceId } from '../device.js';

const STATS_KEY = 'simple-live.stats.v2';

const STATS_DAY_LIMIT = 400; // 每个主播保留最近 400 天
const STATS_ROOM_LIMIT = 300; // 最多统计 300 个主播
const STATS_BYTE_BUDGET = 2.4 * 1024 * 1024; // localStorage 单域约 5MB，留出余量

function statsKey(platform, roomId) {
  return `${platform}:${roomId}`;
}

/// 本地时区的「日」键，不能用 toISOString（那是 UTC，跨时区会把凌晨的观看算到前一天）。
/// 观看统计与屏蔽日期都用它，保持同一种写法。
export function dayKey(timestamp = Date.now()) {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function emptyStats() {
  return { v: 2, rooms: {} };
}

/// 单日桶：合计之外再按设备分一格，`dev[设备 id] = { ms, visits }`。
function emptyDay() {
  return { ms: 0, visits: 0, dev: {} };
}

/// 把一次观看记到本机设备那一格；合计由 `syncDayTotals` 从各设备重算。
function addToDevice(bucket, delta) {
  if (!bucket.dev || typeof bucket.dev !== 'object') bucket.dev = {};
  const id = localDeviceId();
  const cell = bucket.dev[id] || { ms: 0, visits: 0 };
  cell.ms = (Number(cell.ms) || 0) + (Number(delta.ms) || 0);
  cell.visits = (Number(cell.visits) || 0) + (Number(delta.visits) || 0);
  bucket.dev[id] = cell;
}

/// 由各设备格子重算当天合计，保证 `ms` / `visits` 永远等于分设备之和。
function syncDayTotals(bucket) {
  let ms = 0;
  let visits = 0;
  for (const cell of Object.values(bucket.dev || {})) {
    ms += Number(cell?.ms) || 0;
    visits += Number(cell?.visits) || 0;
  }
  bucket.ms = ms;
  bucket.visits = visits;
  return bucket;
}

/// 单日桶的合计：没指定设备时用全部，指定了就只累加选中的设备。
/// 旧数据没有 `dev` 段，按本机设备处理。
function dayTotals(bucket, picked) {
  const dev = bucket?.dev;
  if (!dev || typeof dev !== 'object') {
    if (picked.size && !picked.has(localDeviceId())) return { ms: 0, visits: 0 };
    return { ms: Number(bucket?.ms) || 0, visits: Number(bucket?.visits) || 0 };
  }
  let ms = 0;
  let visits = 0;
  for (const [id, cell] of Object.entries(dev)) {
    if (picked.size && !picked.has(id)) continue;
    ms += Number(cell?.ms) || 0;
    visits += Number(cell?.visits) || 0;
  }
  return { ms, visits };
}

export function loadStats() {
  try {
    const data = JSON.parse(localStorage.getItem(STATS_KEY) || 'null');
    if (data && typeof data === 'object' && data.rooms && typeof data.rooms === 'object') return data;
  } catch {
    /* 损坏时重建 */
  }
  return emptyStats();
}

/// 日键是本地时区的 YYYY-MM-DD，字典序与日期先后一致，比较日期不必逐条解析。
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
function dayBefore(day, cutoffDay) {
  return !DAY_KEY.test(day) || day < cutoffDay;
}

/// 裁剪：先按天保留窗口，再按主播数上限淘汰最久没看的。
function trimStats(stats) {
  const cutoffDay = dayKey(Date.now() - STATS_DAY_LIMIT * 86400000);
  for (const entry of Object.values(stats.rooms)) {
    for (const day of Object.keys(entry.daily || {})) {
      if (dayBefore(day, cutoffDay)) delete entry.daily[day];
    }
  }
  const keys = Object.keys(stats.rooms);
  if (keys.length > STATS_ROOM_LIMIT) {
    keys
      .sort((a, b) => (Number(stats.rooms[b].last_at) || 0) - (Number(stats.rooms[a].last_at) || 0))
      .slice(STATS_ROOM_LIMIT)
      .forEach((key) => delete stats.rooms[key]);
  }
}

function saveStats(stats) {
  trimStats(stats);
  let text = JSON.stringify(stats);
  // 极端情况下（几百个主播 × 400 天）体积仍可能顶到上限，按最久未看逐个丢弃再试。
  while (text.length > STATS_BYTE_BUDGET) {
    const oldest = Object.keys(stats.rooms).sort(
      (a, b) => (Number(stats.rooms[a].last_at) || 0) - (Number(stats.rooms[b].last_at) || 0)
    )[0];
    if (!oldest) break;
    delete stats.rooms[oldest];
    text = JSON.stringify(stats);
  }
  try {
    localStorage.setItem(STATS_KEY, text);
  } catch {
    /* 空间不足时放弃本次统计写入，不影响播放 */
  }
}

function ensureStatsRoom(stats, room) {
  const key = statsKey(room.platform, room.room_id);
  let entry = stats.rooms[key];
  if (!entry) {
    entry = {
      platform: room.platform,
      room_id: String(room.room_id),
      user_name: '',
      cover: '',
      total_ms: 0,
      visits: 0,
      last_at: 0,
      daily: {},
    };
    stats.rooms[key] = entry;
  }
  // 主播改名/换封面时让统计里的展示信息跟上，历史数据不回溯。
  if (room.user_name) entry.user_name = room.user_name;
  const cover = canonicalImage(room.cover || room.avatar || '');
  if (cover) entry.cover = cover;
  return entry;
}

/// 进房一次：点进次数 +1（按天也记一份）。
export function bumpStatsVisit(room) {
  if (!room?.platform || !room?.room_id) return;
  const stats = loadStats();
  const entry = ensureStatsRoom(stats, room);
  const now = Date.now();
  entry.visits = (Number(entry.visits) || 0) + 1;
  entry.last_at = now;
  const day = dayKey(now);
  if (!entry.daily[day]) entry.daily[day] = emptyDay();
  addToDevice(entry.daily[day], { visits: 1 });
  syncDayTotals(entry.daily[day]);
  saveStats(stats);
}

/// 累加一次观看时长（毫秒）。不足 1 秒的碎片不计，避免心跳把噪声写进统计。
export function addWatchTime(platform, roomId, ms) {
  const value = Math.round(Number(ms) || 0);
  if (!platform || !roomId || value < 1000) return;
  const stats = loadStats();
  const entry = stats.rooms[statsKey(platform, roomId)];
  // 没有进房记录说明 history 被清过，这里不新建条目——统计只跟随真实访问。
  if (!entry) return;
  const now = Date.now();
  entry.total_ms = (Number(entry.total_ms) || 0) + value;
  entry.last_at = now;
  const day = dayKey(now);
  if (!entry.daily[day]) entry.daily[day] = emptyDay();
  addToDevice(entry.daily[day], { ms: value });
  syncDayTotals(entry.daily[day]);
  saveStats(stats);
}

export function clearStats() {
  localStorage.removeItem(STATS_KEY);
}

export const STATS_RANGES = [
  { value: 'week', label: '本周' },
  { value: 'month', label: '本月' },
  { value: 'year', label: '今年' },
  { value: 'all', label: '全部' },
];

/// 时间范围的起点（本地零点）。week 按周一起算，和国内习惯一致。
function statsRangeStart(range, now = Date.now()) {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  if (range === 'week') {
    const offset = (date.getDay() + 6) % 7;
    date.setDate(date.getDate() - offset);
    return date.getTime();
  }
  if (range === 'month') return new Date(date.getFullYear(), date.getMonth(), 1).getTime();
  if (range === 'year') return new Date(date.getFullYear(), 0, 1).getTime();
  return 0;
}

/**
 * 聚合出某个时间范围下的统计。
 * `deviceIds` 为空表示全部设备，否则只算选中的那几台。
 * @returns {{range:string,start:number,totalMs:number,totalVisits:number,activeDays:number,rooms:Array}}
 */
export function aggregateStats(range = 'all', now = Date.now(), deviceIds = []) {
  const stats = loadStats();
  const start = statsRangeStart(range, now);
  const startDay = start ? dayKey(start) : '';
  const picked = new Set(Array.isArray(deviceIds) ? deviceIds : []);
  const activeDays = new Set();
  const rooms = [];
  let totalMs = 0;
  let totalVisits = 0;
  for (const entry of Object.values(stats.rooms)) {
    let ms = 0;
    let visits = 0;
    for (const [day, bucket] of Object.entries(entry.daily || {})) {
      if (start && dayBefore(day, startDay)) continue;
      const { ms: dayMs, visits: dayVisits } = dayTotals(bucket, picked);
      if (!dayMs && !dayVisits) continue;
      ms += dayMs;
      visits += dayVisits;
      activeDays.add(day);
    }
    if (!ms && !visits) continue;
    totalMs += ms;
    totalVisits += visits;
    rooms.push({
      platform: entry.platform,
      room_id: entry.room_id,
      user_name: entry.user_name || '',
      cover: entry.cover || '',
      ms,
      visits,
      // 有范围内观看记录才算「最近」，否则按进房时间兜底。
      last_at: Number(entry.last_at) || 0,
    });
  }
  rooms.sort((a, b) => b.ms - a.ms || b.visits - a.visits);
  return { range, start, totalMs, totalVisits, activeDays: activeDays.size, rooms };
}

/// 某个时间范围里出现过的设备，按时长倒序；本机设备即使没数据也会出现在列表里。
/// @returns {Array<{id:string,name:string,ms:number,visits:number}>}
export function statsDevices(range = 'all', now = Date.now()) {
  const stats = loadStats();
  const start = statsRangeStart(range, now);
  const startDay = start ? dayKey(start) : '';
  const found = new Map();
  const bump = (id, ms, visits) => {
    const cell = found.get(id) || { ms: 0, visits: 0 };
    cell.ms += ms;
    cell.visits += visits;
    found.set(id, cell);
  };
  for (const entry of Object.values(stats.rooms)) {
    for (const [day, bucket] of Object.entries(entry.daily || {})) {
      if (start && dayBefore(day, startDay)) continue;
      const dev = bucket?.dev;
      if (!dev || typeof dev !== 'object') {
        bump(localDeviceId(), Number(bucket?.ms) || 0, Number(bucket?.visits) || 0);
        continue;
      }
      for (const [id, cell] of Object.entries(dev)) {
        if (!id) continue;
        bump(id, Number(cell?.ms) || 0, Number(cell?.visits) || 0);
      }
    }
  }
  const local = localDeviceId();
  if (!found.has(local)) found.set(local, { ms: 0, visits: 0 });
  return [...found.entries()]
    .map(([id, value]) => ({ id, name: deviceLabel(id), ...value }))
    .sort((a, b) => b.ms - a.ms || (a.id === local ? -1 : b.id === local ? 1 : 0));
}

/// 关注页排序指数：窗口内的进房次数与观看时长合成。
/// 10 分钟观看折算一次进房，两者同量纲后取对数压缩：常看的主播靠前，一次长挂机压不过长期常看。
function followScore(visits, ms) {
  const units = Math.max(0, Number(visits) || 0) + Math.max(0, Number(ms) || 0) / 600000;
  return Math.log1p(units);
}

/// 最近 `days` 天每个房间的活动指数，只算本机设备。
/// 返回 `Map<platform:roomId, { score, visits, minutes }>`；`days <= 0` 表示本机全部记录。
export function followActivity(days = 7, now = Date.now()) {
  const windowDays = Math.floor(Number(days) || 0);
  const cutoff = windowDays > 0 ? now - windowDays * 86400000 : 0;
  const cutoffDay = cutoff ? dayKey(cutoff) : '';
  const picked = new Set([localDeviceId()]);
  const result = new Map();
  const stats = loadStats();
  for (const [key, entry] of Object.entries(stats.rooms)) {
    let visits = 0;
    let ms = 0;
    for (const [day, bucket] of Object.entries(entry.daily || {})) {
      // 按「日」存的数据：cutoff 当天整天计入，否则近 N 天会少一天。
      if (cutoff && dayBefore(day, cutoffDay)) continue;
      const totals = dayTotals(bucket, picked);
      visits += totals.visits;
      ms += totals.ms;
    }
    if (!visits && !ms) continue;
    result.set(key, { score: followScore(visits, ms), visits, minutes: Math.round(ms / 60000) });
  }
  return result;
}

/// 导入/同步观看统计：按房间、按天合并，冲突字段取较大值。
/// 只接受 `{v:1, rooms:{...}}` 结构，写入前走 saveStats 的裁剪与体积保护。
/// `replace` 为 true 时以空表为底，等于用包里的统计整份替换本机那份。
export function mergeStats(stats, options = {}) {
  if (!stats || typeof stats !== 'object' || !stats.rooms || typeof stats.rooms !== 'object') {
    return 0;
  }
  const merged = options.replace === true ? emptyStats() : loadStats();
  let touched = 0;
  for (const [rawKey, entry] of Object.entries(stats.rooms)) {
    if (!entry || typeof entry !== 'object') continue;
    const platform = String(entry.platform || '').trim();
    const roomId = String(entry.room_id ?? '').trim();
    if (!platform || !roomId) continue;
    const key = statsKey(platform, roomId);
    const target = merged.rooms[key] || {
      platform,
      room_id: roomId,
      user_name: '',
      cover: '',
      total_ms: 0,
      visits: 0,
      last_at: 0,
      daily: {},
    };
    target.user_name = String(entry.user_name || '') || target.user_name;
    target.cover = String(entry.cover || '') || target.cover;
    target.total_ms = Math.max(Number(target.total_ms) || 0, Number(entry.total_ms) || 0);
    target.visits = Math.max(Number(target.visits) || 0, Number(entry.visits) || 0);
    target.last_at = Math.max(Number(target.last_at) || 0, Number(entry.last_at) || 0);
    for (const [day, value] of Object.entries(entry.daily || {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !value || typeof value !== 'object') continue;
      const current = target.daily[day] || emptyDay();
      if (!current.dev || typeof current.dev !== 'object') current.dev = {};
      // 带分设备格子就逐台取大值；旧包只有合计，按本机设备那一格记。
      const incomingDev =
        value.dev && typeof value.dev === 'object'
          ? value.dev
          : { [localDeviceId()]: { ms: value.ms, visits: value.visits } };
      for (const [id, cell] of Object.entries(incomingDev)) {
        const cellKey = String(id || '');
        if (!cellKey) continue;
        const base = current.dev[cellKey] || { ms: 0, visits: 0 };
        current.dev[cellKey] = {
          ms: Math.max(Number(base.ms) || 0, Math.max(0, Number(cell?.ms) || 0)),
          visits: Math.max(Number(base.visits) || 0, Math.max(0, Number(cell?.visits) || 0)),
        };
      }
      target.daily[day] = syncDayTotals(current);
    }
    merged.rooms[key] = target;
    touched += 1;
  }
  saveStats(merged);
  return touched;
}
