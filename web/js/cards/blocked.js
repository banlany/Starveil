// 屏蔽主播与分区：命中的直播间不出现在主页与分区直播，搜索仍能找到。只存本机，随备份/同步包一起走。
import { normalizePlatform } from '../data/api/index.js';

const BLOCKED_KEY = 'starveil.blocked.v1';
const BLOCKED_AREA_KEY = 'starveil.blocked-areas.v1';
/// 上限：屏蔽是低频操作，留够用又不至于把 localStorage 撑满。
const MAX_BLOCKED = 500;
const MAX_BLOCKED_AREAS = 200;

/// 键集合缓存：卡片一屏十几张，每次都去 localStorage 解析一遍不划算；写操作时失效。
let keyCache = null;
let areaCache = null;

/// 屏蔽项的主键 = 平台 + 主播名。抖音的 room_id 按场次下发，用名字才认得同一个人；
/// 名字为空（接口没给）时退回房间号，至少不会把不同主播并成一条。
function blockKey(platform, name, roomId) {
  const id = String(name ?? '').trim().toLowerCase() || `#${String(roomId ?? '')}`;
  return `${platform}:${id}`;
}

/// 分区主键 = 平台 + 分区名（忽略大小写与首尾空白）。
function areaKey(platform, area) {
  return `${platform}:${String(area ?? '').trim().toLowerCase()}`;
}

function readBlocked() {
  try {
    const list = JSON.parse(localStorage.getItem(BLOCKED_KEY) || '[]');
    if (!Array.isArray(list)) return [];
    return list
      .filter((item) => item && typeof item === 'object')
      .map((item) => {
        const platform = normalizePlatform(item.platform);
        const name = String(item.name ?? item.user_name ?? '').trim();
        const roomId = String(item.roomId ?? item.room_id ?? '');
        return {
          key: blockKey(platform, name, roomId),
          platform,
          name,
          roomId,
          blockedAt: Number(item.blockedAt) || 0,
        };
      })
      .filter((item) => item.platform && (item.name || item.roomId));
  } catch {
    return [];
  }
}

/// 写入并截断到上限；返回真正落盘的那份。
function writeBlocked(list) {
  const next = list.slice(0, MAX_BLOCKED);
  try {
    localStorage.setItem(BLOCKED_KEY, JSON.stringify(next));
  } catch {
    // 存储写满时放弃这一次，界面按返回值继续走。
  }
  keyCache = null;
  // 名单变了：缓存里的列表页要重新过滤，由外壳决定丢哪些页面（见 router.js）。
  window.dispatchEvent(new CustomEvent('starveil:blocked'));
  return next;
}

function readBlockedAreas() {
  try {
    const list = JSON.parse(localStorage.getItem(BLOCKED_AREA_KEY) || '[]');
    if (!Array.isArray(list)) return [];
    return list
      .filter((item) => item && typeof item === 'object')
      .map((item) => {
        const platform = normalizePlatform(item.platform);
        const area = String(item.area ?? '').trim();
        return {
          key: areaKey(platform, area),
          platform,
          area,
          blockedAt: Number(item.blockedAt) || 0,
        };
      })
      .filter((item) => item.platform && item.area);
  } catch {
    return [];
  }
}

function writeBlockedAreas(list) {
  const next = list.slice(0, MAX_BLOCKED_AREAS);
  try {
    localStorage.setItem(BLOCKED_AREA_KEY, JSON.stringify(next));
  } catch {
    // 同上。
  }
  areaCache = null;
  window.dispatchEvent(new CustomEvent('starveil:blocked'));
  return next;
}

export function loadBlocked() {
  return readBlocked();
}

export function loadBlockedAreas() {
  return readBlockedAreas();
}

/// 列表只判断「有没有被屏蔽」，键集合读一次就够，写操作时由写入函数清掉。
function keySet() {
  if (!keyCache) keyCache = new Set(readBlocked().map((item) => item.key));
  return keyCache;
}

function areaSet() {
  if (!areaCache) areaCache = new Set(readBlockedAreas().map((item) => item.key));
  return areaCache;
}

/// 房间是否来自被屏蔽的主播。
export function isBlocked(room, platform = room?.platform) {
  const id = normalizePlatform(platform || '');
  if (!id) return false;
  return keySet().has(blockKey(id, room?.user_name, room?.room_id));
}

/// 分区是否被屏蔽。
export function isAreaBlocked(platform, area) {
  const id = normalizePlatform(platform || '');
  const name = String(area ?? '').trim();
  if (!id || !name) return false;
  return areaSet().has(areaKey(id, name));
}

/// 只在列表里剔掉被屏蔽的主播与分区，不改动调用方的数据槽。
export function filterBlocked(rooms, platform) {
  if (!keySet().size && !areaSet().size) return rooms;
  return rooms.filter((room) => {
    const id = platform || room.platform;
    return !isBlocked(room, id) && !isAreaBlocked(id, room.area);
  });
}

/// 加入或移除主播屏蔽；返回加入后的状态。只存识别主播所需的平台、名字、房间号与时间。
export function toggleBlock(room) {
  const platform = normalizePlatform(room?.platform);
  if (!platform) return false;
  const name = String(room.user_name || '').trim();
  const roomId = String(room.room_id ?? '');
  const key = blockKey(platform, name, roomId);
  const list = readBlocked();
  const index = list.findIndex((item) => item.key === key);
  if (index >= 0) {
    list.splice(index, 1);
    writeBlocked(list);
    return false;
  }
  list.unshift({
    key,
    platform,
    name,
    roomId,
    blockedAt: Date.now(),
  });
  writeBlocked(list);
  return true;
}

/// 加入或移除分区屏蔽；返回加入后的状态。
export function toggleBlockArea(platform, area) {
  const id = normalizePlatform(platform);
  const name = String(area ?? '').trim();
  if (!id || !name) return false;
  const key = areaKey(id, name);
  const list = readBlockedAreas();
  const index = list.findIndex((item) => item.key === key);
  if (index >= 0) {
    list.splice(index, 1);
    writeBlockedAreas(list);
    return false;
  }
  list.unshift({
    key,
    platform: id,
    area: name,
    blockedAt: Date.now(),
  });
  writeBlockedAreas(list);
  return true;
}

/// 按主键解除主播屏蔽，返回剩余列表。
export function removeBlocked(key) {
  return writeBlocked(readBlocked().filter((item) => item.key !== key));
}

export function clearBlocked() {
  return writeBlocked([]);
}

/// 按主键解除分区屏蔽，返回剩余列表。
export function removeBlockedArea(key) {
  return writeBlockedAreas(readBlockedAreas().filter((item) => item.key !== key));
}

export function clearBlockedAreas() {
  return writeBlockedAreas([]);
}

/// 同步包合并：按平台 + 主播名去重，本机没有的补进来。
/// 返回包里的条数；全都已经在名单里时不写盘，免得白派发一次变更事件。
/// `replace` 为 true 时以空名单为底，等于用包里的名单整份替换本机那份。
export function mergeBlocked(incoming, options = {}) {
  if (!Array.isArray(incoming)) return 0;
  const replace = options.replace === true;
  const list = replace ? [] : readBlocked();
  const index = new Map(list.map((item) => [item.key, item]));
  let count = 0;
  let changed = false;
  for (const item of incoming) {
    const platform = normalizePlatform(item?.platform);
    const name = String(item?.name ?? item?.userName ?? '').trim();
    const roomId = String(item?.roomId ?? item?.room_id ?? '');
    if (!platform || (!name && !roomId)) continue;
    count += 1;
    const key = blockKey(platform, name, roomId);
    if (index.has(key)) continue;
    index.set(key, {
      key,
      platform,
      name,
      roomId,
      blockedAt: Number(item.blockedAt) || Date.now(),
    });
    changed = true;
  }
  if (changed || replace) writeBlocked([...index.values()]);
  return count;
}

/// 分区屏蔽合并：按平台 + 分区名去重，`replace` 语义同上。
export function mergeBlockedAreas(incoming, options = {}) {
  if (!Array.isArray(incoming)) return 0;
  const replace = options.replace === true;
  const list = replace ? [] : readBlockedAreas();
  const index = new Map(list.map((item) => [item.key, item]));
  let count = 0;
  let changed = false;
  for (const item of incoming) {
    const platform = normalizePlatform(item?.platform);
    const area = String(item?.area ?? item?.name ?? '').trim();
    if (!platform || !area) continue;
    count += 1;
    const key = areaKey(platform, area);
    if (index.has(key)) continue;
    index.set(key, {
      key,
      platform,
      area,
      blockedAt: Number(item.blockedAt) || Date.now(),
    });
    changed = true;
  }
  if (changed || replace) writeBlockedAreas([...index.values()]);
  return count;
}
