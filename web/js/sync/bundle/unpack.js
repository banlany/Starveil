// 外部数据导入：starveil 备份与中立同步包，按格式归一后合并进本机。
import { ALL_PLATFORMS, api, canonicalImage, normalizePlatform, roomUrl } from '../../data/api/index.js';
import { mergeCategoryFavorites } from '../../cards/favorites.js';
import { mergeBlocked } from '../../cards/blocked.js';
import { mergeDeviceNames } from '../../data/device.js';
import { hasSkin } from '../../theme/registry.js';
import { sanitizeOverrides } from '../../theme/overrides.js';
import { sanitizeMotion } from '../../core/motion.js';
import {
  ACCOUNT_PLATFORMS,
  applyTheme,
  clone,
  followKey,
  HISTORY_LIMIT,
  loadFollow,
  loadHistory,
  loadLogin,
  merge,
  mergeSearchHistory,
  mergeStats,
  normalizeRepeat,
  saveFollow,
  saveHistory,
  saveLogin,
  saveSettings,
  state,
} from '../../data/store/index.js';
import { BUNDLE_VERSION } from './version.js';

/// 主题色只收十六进制色值：非法值写进 `--accent` 会让 color-mix 与派生色一起失效。
function sanitizeAccent(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(text) ? text : '';
}

/// 判断一份 JSON 属于哪种格式，认不出来返回 null。
function detectFormat(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (Array.isArray(data.follows) || Array.isArray(data.accounts)) return 'starveil-backup';
  // 所有内容开关都关掉的同步包只剩 settings 与搜索历史，也要能认出来。
  if (
    Array.isArray(data.follow) ||
    Array.isArray(data.history) ||
    Array.isArray(data.categoryFavorites) ||
    Array.isArray(data.blocked) ||
    Array.isArray(data.search) ||
    (data.settings && typeof data.settings === 'object')
  ) {
    return 'bundle';
  }
  return null;
}

/**
 * 导入任意支持格式，返回给 UI 展示的摘要。
 * `mode` 决定多条目数据怎么落地：`merge` 取并集，`replace` 用包里的整份替换本机那份。
 * @returns {{format:string, follows:number, history:number, settings:number,
 *            search:number, stats:number, favorites:number, blocked:number,
 *            accounts:string[], skipped:Object<string,number>, truncated:number}}
 */
export async function importData(data, mode = 'merge') {
  const format = detectFormat(data);
  if (!format) throw new Error('无法识别的文件格式');
  if (format === 'starveil-backup') {
    return importBundle(
      {
        settings: data.settings,
        follow: data.follows,
        history: data.history,
        // 取不到就跳过，不覆盖本机。
        search: data.search,
        stats: data.stats,
        categoryFavorites: data.categoryFavorites,
        blocked: data.blocked,
      },
      { accounts: data.accounts, format, mode }
    );
  }
  return importBundle(data, { format, mode });
}

/// 屏蔽词表是换行分隔的文本：合并时按行取并集，本机顺序在前。
function unionKeywords(local, incoming) {
  const lines = String(local || '')
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean);
  const seen = new Set(lines);
  for (const line of String(incoming || '').split('\n')) {
    const text = line.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    lines.push(text);
  }
  return lines.join('\n');
}

async function importBundle(data, options = {}) {
  const skipped = {};
  // 多条目数据的落地方式：合并取并集，覆盖用包里的整份替换本机那份。
  const replace = options.mode === 'replace';
  let truncated = 0;
  let followCount = 0;
  let historyCount = 0;

  // 更高版本的包可能带本机不认识的语义，拒绝比静默合并安全。
  const version = Number(data.version) || 1;
  if (version > BUNDLE_VERSION) {
    throw new Error(
      `同步包版本 ${version} 高于本机支持的 ${BUNDLE_VERSION}，请先升级应用`
    );
  }

  if (Array.isArray(data.follow)) {
    const followMap = new Map(
      (replace ? [] : loadFollow()).map((item) => [followKey(item.platform, item.room_id), item])
    );
    for (const item of data.follow) {
      const platform = normalizePlatform(item?.platform);
      // 中立包用驼峰，starveil 自己的结构是蛇形，两种都认。
      const roomId = String(item?.roomId ?? item?.room_id ?? '');
      if (!platform || !roomId) continue;
      if (!ALL_PLATFORMS.includes(platform)) {
        skipped[platform] = (skipped[platform] || 0) + 1;
        continue;
      }
      const key = followKey(platform, roomId);
      const base = followMap.get(key) || {};
      // 标签取并集：两台设备各自加的标签都保留，本机顺序在前。
      const baseTags = Array.isArray(base.tags)
        ? base.tags.map((tag) => String(tag).trim()).filter(Boolean)
        : [];
      const incomingTags = Array.isArray(item.tags)
        ? item.tags.map((tag) => String(tag).trim()).filter(Boolean)
        : [];
      const baseAdded = Number(base.added_at) || 0;
      const incomingAdded = Number(item.addedAt) || Number(item.added_at) || 0;
      followMap.set(key, {
        ...base,
        platform,
        room_id: roomId,
        user_name: item.userName || item.user_name || base.user_name || '',
        title: item.title || base.title || '',
        avatar: canonicalImage(item.face || item.avatar || base.avatar || ''),
        cover: canonicalImage(item.cover || base.cover || ''),
        online: Number(item.online) || Number(base.online) || 0,
        live: Boolean(base.live),
        area: item.area || base.area || '',
        tags: [...new Set([...baseTags, ...incomingTags])],
        // 收藏、点击数、最近访问取并集或较大值，不因较旧的包回退。
        starred: Boolean(base.starred) || Boolean(item.starred),
        added_at:
          baseAdded && incomingAdded ? Math.min(baseAdded, incomingAdded) : baseAdded || incomingAdded || Date.now(),
        clicks: Math.max(Number(base.clicks) || 0, Number(item.clicks) || 0),
        lastVisit: Math.max(Number(base.lastVisit) || 0, Number(item.lastVisit) || 0),
        url: base.url || roomUrl(platform, roomId),
      });
      followCount += 1;
    }
    saveFollow([...followMap.values()]);
  }

  if (Array.isArray(data.history)) {
    const historyMap = new Map(
      (replace ? [] : loadHistory()).map((item) => [followKey(item.platform, item.room_id), item])
    );
    for (const item of data.history) {
      const platform = normalizePlatform(item?.platform);
      const roomId = String(item?.roomId ?? item?.room_id ?? '');
      if (!platform || !roomId) continue;
      if (!ALL_PLATFORMS.includes(platform)) {
        skipped[platform] = (skipped[platform] || 0) + 1;
        continue;
      }
      const key = followKey(platform, roomId);
      const base = historyMap.get(key);
      const incoming = {
        platform,
        room_id: roomId,
        title: item.title || item.userName || item.user_name || '',
        user_name: item.userName || item.user_name || '',
        cover: canonicalImage(item.face || item.cover || ''),
        online: Number(item.online) || 0,
        area: item.area || '',
        device: item.device || '',
        watched_at: Number(item.updatedAt) || Number(item.watched_at) || 0,
      };
      if (!base) {
        historyMap.set(key, incoming);
      } else {
        // 同一房间保留最近看的那条，平手保留本机；较旧的一条只用来补空缺字段。
        const baseAt = Number(base.watched_at) || 0;
        const newer = incoming.watched_at > baseAt ? incoming : base;
        const older = incoming.watched_at > baseAt ? base : incoming;
        historyMap.set(key, {
          ...newer,
          title: newer.title || older.title || '',
          user_name: newer.user_name || older.user_name || '',
          cover: canonicalImage(newer.cover || older.cover || ''),
          online: Number(newer.online) || Number(older.online) || 0,
          area: newer.area || older.area || '',
          device: newer.device || older.device || '',
          watched_at: Math.max(baseAt, incoming.watched_at),
        });
      }
      historyCount += 1;
    }
    const merged = [...historyMap.values()].sort(
      (a, b) => (Number(b.watched_at) || 0) - (Number(a.watched_at) || 0)
    );
    truncated = Math.max(0, merged.length - HISTORY_LIMIT);
    saveHistory(merged);
  }

  let settingsCount = 0;
  if (data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) {
    // 合并前剔除类型不对的整段，避免后续读字段抛错。
    const patch = clone(data.settings);
    for (const key of ['home', 'appearance', 'player', 'live', 'danmaku', 'follow', 'sync', 'other']) {
      const value = patch[key];
      if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
        delete patch[key];
      }
    }
    if (patch.appearance && typeof patch.appearance === 'object') {
      // 同步包只带皮肤 id，本机没有这个 id 时保留本机皮肤。
      if (patch.appearance.skin && !hasSkin(String(patch.appearance.skin))) {
        delete patch.appearance.skin;
        skipped.skin = 1;
      }
      if (patch.appearance.overrides !== undefined) {
        patch.appearance.overrides = sanitizeOverrides(patch.appearance.overrides);
      }
      if (patch.appearance.overridesEnabled !== undefined) {
        patch.appearance.overridesEnabled = patch.appearance.overridesEnabled !== false;
      }
      if (patch.appearance.motion !== undefined) {
        const motion = sanitizeMotion(patch.appearance.motion, '');
        if (motion) patch.appearance.motion = motion;
        else delete patch.appearance.motion;
      }
      // 主题色按皮肤各存一份：只留合法色值与本机存在的皮肤。
      const accents = {};
      const incoming = patch.appearance.accents;
      if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
        for (const [id, color] of Object.entries(incoming)) {
          const hex = sanitizeAccent(color);
          if (hex && hasSkin(id)) accents[id] = hex;
        }
      }
      if (Object.keys(accents).length) patch.appearance.accents = accents;
      else delete patch.appearance.accents;
    }
    if (patch.danmaku && typeof patch.danmaku === 'object') {
      // 发送相关开关与解锁状态只属于本机，包里的值不采用。
      delete patch.danmaku.sendUnlocked;
      delete patch.danmaku.sendEnabled;
      delete patch.danmaku.localSend;
      // 屏蔽词表是多条目数据：合并时按行取并集，覆盖时直接用包里那份。
      if (!replace && typeof patch.danmaku.blockKeywords === 'string') {
        patch.danmaku.blockKeywords = unionKeywords(
          state.settings.danmaku?.blockKeywords,
          patch.danmaku.blockKeywords
        );
      }
    }
    // 缓冲档位只剩低延迟与标准。
    if (patch.player && typeof patch.player === 'object') {
      if (patch.player.buffer !== undefined) {
        patch.player.buffer = patch.player.buffer === 'low' ? 'low' : 'normal';
      }
    }
    if (patch.other && typeof patch.other === 'object') {
      // 内存管理等级按设备定，包里的值不采用。
      delete patch.other.memoryLevel;
    }
    if (patch.sync && typeof patch.sync === 'object') {
      // 同步通道配置只属于本机：包里可能带着对端的 WebDAV 地址与内容开关，
      // 合并进来会让本机拿自己的口令去连别人的服务器，或把 Cookie 一起发出去。
      delete patch.sync.webdav;
      delete patch.sync.includeFollows;
      delete patch.sync.includeHistory;
      delete patch.sync.includeAccounts;
      delete patch.sync.includeAppearance;
      delete patch.sync.includeDanmaku;
      delete patch.sync.includeShield;
      delete patch.sync.includeBlocked;
      delete patch.sync.lastSyncAt;
      if (!Object.keys(patch.sync).length) delete patch.sync;
    }
    state.settings = merge(clone(state.settings), patch);
    // 重复合并与重复过滤互斥，判定模式归到两档：导入包一并归一。
    normalizeRepeat(state.settings.danmaku);
    saveSettings();
    applyTheme();
    settingsCount = Object.keys(patch).length;
  }

  // 搜索历史与统计仅当包内带这两段时才合并；统计按房间按天取大值。
  let searchCount = 0;
  if (Array.isArray(data.search)) {
    searchCount = mergeSearchHistory(data.search, { replace });
  }
  let statsCount = 0;
  if (data.stats && typeof data.stats === 'object') {
    statsCount = await mergeStats(data.stats, { replace });
  }
  // 设备表：只补缺的名字，同名以本机为准。
  if (data.devices) mergeDeviceNames(data.devices);
  // 分类书签：按平台 + 分区合并，缺的补进来，已有的只补图标与上级分区名。
  let favoritesCount = 0;
  if (Array.isArray(data.categoryFavorites)) {
    favoritesCount = mergeCategoryFavorites(data.categoryFavorites, { replace });
  }
  // 屏蔽主播：按平台 + 主播名合并，包内没有这一段时保持本机列表不动。
  const blockedCount = Array.isArray(data.blocked) ? mergeBlocked(data.blocked, { replace }) : 0;

  // 登录信息：备份走 options.accounts，同步包走 accounts 字段，前者优先。
  const incomingAccounts = options.accounts || data.accounts || {};
  const accounts = [];
  for (const platform of ACCOUNT_PLATFORMS) {
    const login = incomingAccounts?.[platform];
    if (!login?.cookie) continue;
    saveLogin(platform, login);
    accounts.push(platform);
  }

  return {
    format: options.format || 'bundle',
    follows: followCount,
    history: historyCount,
    favorites: favoritesCount,
    blocked: blockedCount,
    settings: settingsCount,
    search: searchCount,
    stats: statsCount,
    accounts,
    skipped,
    truncated,
  };
}

/// 导入数据并把 Cookie 注回后端；启动自动拉取、文件导入、WebDAV、局域网同步共用。
export async function applyImport(data, mode = 'merge') {
  const summary = await importData(data, mode);
  for (const platform of summary.accounts || []) {
    const login = loadLogin(platform);
    if (login?.cookie) await api.setCookie(platform, login.cookie).catch(() => {});
  }
  return summary;
}
