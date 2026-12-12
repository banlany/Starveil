// 屏蔽主播：主页与分区直播不再出现，搜索仍能搜到。只存本机，随备份/同步包一起走。
import { canonicalImage, normalizePlatform } from '../data/api/index.js';

const BLOCKED_KEY = 'simple-live.blocked.v1';
/// 上限：屏蔽是低频操作，留够用又不至于把 localStorage 撑满。
const MAX_BLOCKED = 500;

/// 键集合缓存：卡片一屏十几张，每次都去 localStorage 解析一遍不划算；写操作时失效。
let keyCache = null;

/// 屏蔽项的主键 = 平台 + 主播名。抖音的 room_id 按场次下发，用名字才认得同一个人；
/// 名字为空（接口没给）时退回房间号，至少不会把不同主播并成一条。
function blockKey(platform, name, roomId) {
  const id = String(name ?? '').trim().toLowerCase() || `#${String(roomId ?? '')}`;
  return `${platform}:${id}`;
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
          ...item,
          key: blockKey(platform, name, roomId),
          platform,
          name,
          roomId,
          avatar: String(item.avatar || ''),
          cover: String(item.cover || ''),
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
  // 名单变了：缓存里的列表页要重新过滤，由外壳决定丢哪些页面（见 app.js）。
  window.dispatchEvent(new CustomEvent('simple-live:blocked'));
  return next;
}

export function loadBlocked() {
  return readBlocked();
}

/// 列表只判断「有没有被屏蔽」，键集合读一次就够，写操作时由 writeBlocked 清掉。
function keySet() {
  if (!keyCache) keyCache = new Set(readBlocked().map((item) => item.key));
  return keyCache;
}

/// 房间是否来自被屏蔽的主播。
function isBlocked(room, platform = room?.platform) {
  const id = normalizePlatform(platform || '');
  if (!id) return false;
  return keySet().has(blockKey(id, room?.user_name, room?.room_id));
}

/// 只在列表里剔掉被屏蔽的条目，不改动调用方的数据槽。
export function filterBlocked(rooms, platform) {
  if (!keySet().size) return rooms;
  return rooms.filter((room) => !isBlocked(room, platform || room.platform));
}

/// 加入或移除屏蔽；返回加入后的状态。房间信息一并存下来，设置页要显示头像与平台。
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
    avatar: canonicalImage(room.avatar || ''),
    cover: canonicalImage(room.cover || ''),
    blockedAt: Date.now(),
  });
  writeBlocked(list);
  return true;
}

/// 按主键解除屏蔽，返回剩余列表。
export function removeBlocked(key) {
  return writeBlocked(readBlocked().filter((item) => item.key !== key));
}

export function clearBlocked() {
  return writeBlocked([]);
}

/// 同步包合并：按平台 + 主播名去重，本机没有的补进来，已有的只补空缺字段。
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
    const base = index.get(key);
    if (base) {
      if (!base.avatar && item.avatar) {
        base.avatar = canonicalImage(item.avatar);
        changed = true;
      }
      if (!base.cover && item.cover) {
        base.cover = canonicalImage(item.cover);
        changed = true;
      }
      continue;
    }
    index.set(key, {
      key,
      platform,
      name,
      roomId,
      avatar: canonicalImage(item.avatar || ''),
      cover: canonicalImage(item.cover || ''),
      blockedAt: Number(item.blockedAt) || Date.now(),
    });
    changed = true;
  }
  if (changed || replace) writeBlocked([...index.values()]);
  return count;
}
