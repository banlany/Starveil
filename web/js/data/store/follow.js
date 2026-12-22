// 关注列表：标签、直播状态与进房计数。
import { canonicalImage, roomUrl } from '../api/index.js';

const FOLLOW_KEY = 'simple-live.follow.v2';
const FOLLOW_TAGS_KEY = 'simple-live.follow-tags.v1';

/// 关注与标签的存储原文，用来判断缓存页回到前台时数据是否变过。
export function followDataSignature() {
  return `${localStorage.getItem(FOLLOW_KEY) || ''}\u0000${localStorage.getItem(FOLLOW_TAGS_KEY) || ''}`;
}

export function loadFollow() {
  try {
    const list = JSON.parse(localStorage.getItem(FOLLOW_KEY) || '[]');
    if (!Array.isArray(list)) return [];
    // 旧记录只有一个 tag 字符串，读出来统一成 tags 数组；「默认」视为未分组。
    return list.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const next = { ...item, tags: followTagsOf(item) };
      delete next.tag;
      return next;
    });
  } catch {
    return [];
  }
}

/// 关注项所属标签。兼容旧版单标签字段，返回值总是数组。
export function followTagsOf(item) {
  if (Array.isArray(item?.tags)) {
    return item.tags.filter((tag) => typeof tag === 'string' && tag.trim());
  }
  const tag = String(item?.tag || '').trim();
  return tag && tag !== '默认' ? [tag] : [];
}

export function saveFollow(list) {
  localStorage.setItem(FOLLOW_KEY, JSON.stringify(list));
}

/// 标签表：独立保存，空标签也能留下；关注项里出现的标签读取时一并合并。
export function loadFollowTags() {
  try {
    const list = JSON.parse(localStorage.getItem(FOLLOW_TAGS_KEY) || '[]');
    return Array.isArray(list) ? list.filter((tag) => typeof tag === 'string' && tag.trim()) : [];
  } catch {
    return [];
  }
}

export function saveFollowTags(list) {
  const unique = [...new Set(list.map((tag) => String(tag).trim()).filter(Boolean))];
  localStorage.setItem(FOLLOW_TAGS_KEY, JSON.stringify(unique));
  return unique;
}

/// 标签表顺序优先，再补上关注项里出现但表里没有的标签。
export function allFollowTags() {
  const tags = loadFollowTags();
  const seen = new Set(tags);
  for (const item of loadFollow()) {
    for (const tag of followTagsOf(item)) {
      if (seen.has(tag)) continue;
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

export function followKey(platform, roomId) {
  return `${platform}:${roomId}`;
}

// 本进程启动时刻：在此之前确认的状态一律作废。
const SESSION_START = Date.now();

/// 关注主播的直播状态：`live`，`offline`，`unknown`。
/// `live` 是上次确认的结果，`checked_at` 是确认时间；
/// 本机启动前确认的一律按 `unknown` 处理。
export function followStatusOf(item) {
  const at = Number(item?.checked_at) || 0;
  if (at < SESSION_START) return 'unknown';
  return item.live ? 'live' : 'offline';
}

export function isFollowing(platform, roomId) {
  return loadFollow().some((item) => followKey(item.platform, item.room_id) === followKey(platform, roomId));
}

export function toggleFollow(room) {
  const list = loadFollow();
  const key = followKey(room.platform, room.room_id);
  const index = list.findIndex((item) => followKey(item.platform, item.room_id) === key);
  if (index >= 0) {
    list.splice(index, 1);
    saveFollow(list);
    return false;
  }
  list.unshift({
    platform: room.platform,
    room_id: String(room.room_id),
    user_name: room.user_name || '',
    title: room.title || '',
    avatar: canonicalImage(room.avatar || room.cover || ''),
    cover: canonicalImage(room.cover || ''),
    online: Number(room.online) || 0,
    live: Boolean(room.live),
    checked_at: Date.now(),
    area: room.area || '',
    url: room.url || roomUrl(room.platform, room.room_id),
    tags: followTagsOf(room),
    starred: false,
    added_at: Date.now(),
  });
  saveFollow(list);
  return true;
}

export function updateFollow(platform, roomId, patch) {
  const list = loadFollow();
  const index = list.findIndex((item) => followKey(item.platform, item.room_id) === followKey(platform, roomId));
  if (index >= 0) {
    list[index] = { ...list[index], ...patch };
    saveFollow(list);
  }
  return list;
}

/// 记录一次进房：关注列表里的主播累加点击次数与最近访问时间，用于关注页排序。
export function touchFollowVisit(platform, roomId) {
  const list = loadFollow();
  const index = list.findIndex((item) => followKey(item.platform, item.room_id) === followKey(platform, roomId));
  if (index < 0) return;
  list[index].clicks = (Number(list[index].clicks) || 0) + 1;
  list[index].lastVisit = Date.now();
  saveFollow(list);
}

export function removeFollow(platform, roomId) {
  const list = loadFollow().filter((item) => followKey(item.platform, item.room_id) !== followKey(platform, roomId));
  saveFollow(list);
  return list;
}
