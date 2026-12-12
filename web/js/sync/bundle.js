// 外部数据导入与同步包构建。
// 支持的输入：starveil 备份、中立同步包。

import { canonicalImage, ENABLED_PLATFORMS, normalizePlatform, roomUrl } from '../data/api/index.js';
import { loadCategoryFavorites, mergeCategoryFavorites } from '../cards/favorites.js';
import { loadBlocked, mergeBlocked } from '../cards/blocked.js';
import { loadDeviceNames, mergeDeviceNames } from '../data/device.js';
import { hasSkin } from '../theme/registry.js';
import { sanitizeOverrides } from '../theme/overrides.js';
import { sanitizeMotion } from '../core/motion.js';
import {
  ACCOUNT_PLATFORMS,
  applyTheme,
  clone,
  DEFAULT_SETTINGS,
  dropDeprecated,
  collectAccounts,
  followKey,
  followTagsOf,
  HISTORY_LIMIT,
  loadFollow,
  loadHistory,
  loadSearchHistory,
  loadStats,
  merge,
  mergeSearchHistory,
  mergeStats,
  normalizeRepeat,
  saveFollow,
  saveHistory,
  saveLogin,
  saveSettings,
  state,
} from '../data/store/index.js';

/// 同步包版本号；v2 起含搜索历史与观看统计。
const BUNDLE_VERSION = 2;
/// 清单里显示的平台名，只用于文案。真正决定带谁的是 store 的 ACCOUNT_PLATFORMS。
const PLATFORM_LABELS = {
  bilibili: '哔哩哔哩',
  douyu: '斗鱼',
  douyin: '抖音',
  kuaishou: '快手',
  huya: '虎牙',
};

/// 主题色只收十六进制色值：非法值写进 `--accent` 会让 color-mix 与派生色一起失效。
function sanitizeAccent(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(text) ? text : '';
}

/// 弹幕设置里的屏蔽词字段：屏蔽开关与词表。单独一个同步开关。
const SHIELD_KEYS = ['block', 'blockKeywords'];

/// 同步包内容清单，设置页据此渲染说明；增删字段时同步修改。
export function bundleScope() {
  const {
    includeFollows,
    includeHistory,
    includeAppearance,
    includeDanmaku,
    includeShield,
    includeBlocked,
    includeAccounts,
  } = bundleOptions();
  const skip = [];
  if (!includeAppearance) skip.push('皮肤与高级外观');
  if (!includeDanmaku) skip.push('弹幕显示设置');
  if (!includeShield) skip.push('弹幕屏蔽词');
  skip.push('同步通道配置');
  const settingsNote = `设置（不含${skip.join('、')}）`;
  const included = [settingsNote];
  // 关联：关注列表与分类书签是同一类「我收藏的入口」，共用一个开关。
  if (includeFollows) included.push('关注与分类书签');
  if (includeHistory) included.push('观看记录与统计');
  if (includeAppearance) included.push('皮肤与高级外观');
  if (includeDanmaku) included.push('弹幕显示设置');
  if (includeShield) included.push('弹幕屏蔽词');
  if (includeBlocked) included.push('屏蔽主播列表');
  included.push('搜索历史');
  // 平台名从 ACCOUNT_PLATFORMS 派生。
  const accountNames = ACCOUNT_PLATFORMS.map((platform) => PLATFORM_LABELS[platform] || platform).join(' / ');
  if (includeAccounts) included.push(`登录 Cookie（${accountNames}）`);

  const excluded = [
    // 凭据：WebDAV 地址、账号与口令只属于本机，它本身是上传通道的钥匙。
    'WebDAV 地址、账号与口令',
    '同步内容开关与上次同步时间',
    // 首次运行状态：换个设备就该各自确认一次免责声明，包不替对方做决定。
    '首次运行状态（免责声明确认）',
    // 跟物理设备绑定：窗口位置搬到手机上没有意义，聊天栏宽度换屏就错位。
    '窗口位置与大小、聊天栏宽度',
    // 内存管理等级同理：按设备内存定。
    '内存管理等级',
    // 按平台记的「第几档清晰度」：桌面存 1080 搬到手机上会直接卡死。
    '各平台记住的清晰度',
    // 播放音量：与设备和听感绑定，只在本机有意义。
    '播放音量',
  ];
  // 关闭的项排在前面。
  if (!includeAccounts) excluded.unshift('登录 Cookie（已关闭）');
  if (!includeAppearance) excluded.unshift('皮肤与高级外观（已关闭）');
  if (!includeShield) excluded.unshift('弹幕屏蔽词（已关闭）');
  if (!includeBlocked) excluded.unshift('屏蔽主播列表（已关闭）');
  if (!includeDanmaku) excluded.unshift('弹幕显示设置（已关闭）');
  if (!includeHistory) excluded.unshift('观看记录与统计（已关闭）');
  if (!includeFollows) excluded.unshift('关注与分类书签（已关闭）');
  return { included, excluded };
}

/// 读当前设置里的同步取舍。默认值只来自 store.js 的 DEFAULT_SETTINGS.sync。
function bundleOptions() {
  const sync = state.settings?.sync ?? {};
  const fallback = DEFAULT_SETTINGS.sync;
  return {
    includeFollows: sync.includeFollows ?? fallback.includeFollows,
    includeHistory: sync.includeHistory ?? fallback.includeHistory,
    includeAppearance: sync.includeAppearance ?? fallback.includeAppearance,
    includeDanmaku: sync.includeDanmaku ?? fallback.includeDanmaku,
    includeShield: sync.includeShield ?? fallback.includeShield,
    includeBlocked: sync.includeBlocked ?? fallback.includeBlocked,
    includeAccounts: sync.includeAccounts ?? fallback.includeAccounts,
  };
}

/// 参与同步与导出的本机数据（中立格式，驼峰字段）。
/// `history` / `accounts` 由同步内容开关决定，关闭时整段不写。
export function buildBundle() {
  // 同步通道本身只属于本机：WebDAV 地址、账号、口令与内容开关留在本机，
  // 带过去会让对端拿自己的口令去连另一台设备填的服务器。
  const settings = clone(state.settings ?? {});
  if (settings.sync) {
    delete settings.sync.webdav;
    delete settings.sync.includeFollows;
    delete settings.sync.includeHistory;
    delete settings.sync.includeAccounts;
    delete settings.sync.includeAppearance;
    delete settings.sync.includeDanmaku;
    delete settings.sync.includeShield;
    delete settings.sync.includeBlocked;
    delete settings.sync.lastSyncAt;
    if (!Object.keys(settings.sync).length) delete settings.sync;
  }
  // 首次运行状态不跨设备传递。
  delete settings.disclaimerAccepted;
  delete settings.firstRun;
  // 内存管理等级按设备内存定，不跟着包走。
  delete settings.other?.memoryLevel;

  const {
    includeFollows,
    includeHistory,
    includeAppearance,
    includeDanmaku,
    includeShield,
    includeBlocked,
    includeAccounts,
  } = bundleOptions();
  // 关闭时摘掉外观段：导入侧没有这一段就不动本机皮肤与高级外观。
  if (!includeAppearance) {
    delete settings.appearance;
    // 顶层 theme / accent 只是外观的镜像，一并摘掉。
    delete settings.theme;
    delete settings.accent;
  }
  // 弹幕显示设置与屏蔽词各自成段：关掉哪段就摘掉哪段的字段，
  // 导入侧没收到这些字段就保留本机值。
  if (settings.danmaku) {
    // 发送相关开关与解锁状态只属于本机：一个是本机娱乐开关，一个不外露。
    delete settings.danmaku.sendUnlocked;
    delete settings.danmaku.sendEnabled;
    delete settings.danmaku.localSend;
    const kept = includeDanmaku ? { ...settings.danmaku } : {};
    for (const key of SHIELD_KEYS) {
      if (includeShield && key in settings.danmaku) kept[key] = settings.danmaku[key];
      else delete kept[key];
    }
    if (Object.keys(kept).length) settings.danmaku = kept;
    else delete settings.danmaku;
  }
  const bundle = {
    version: BUNDLE_VERSION,
    app: 'Starveil',
    exportedAt: new Date().toISOString(),
    settings,
    // 搜索历史始终带上；观看记录与统计由同步内容开关决定。
    search: loadSearchHistory(),
  };

  // 关注与分类书签共用一个开关：两者都是「我收藏的入口」，拆开同步只会让对端半套数据。
  if (includeFollows) {
    bundle.follow = loadFollow().map((item) => ({
      platform: item.platform,
      roomId: String(item.room_id ?? ''),
      userName: item.user_name || '',
      title: item.title || '',
      face: item.avatar || '',
      cover: item.cover || '',
      area: item.area || '',
      // tag 保留给只认单标签的旧版；tags 是本版的多标签列表。
      tag: followTagsOf(item)[0] || '默认',
      tags: followTagsOf(item),
      starred: Boolean(item.starred),
      addedAt: Number(item.added_at) || 0,
      clicks: Number(item.clicks) || 0,
      lastVisit: Number(item.lastVisit) || 0,
    }));
    // 分类书签：只存本机的小列表，随包一起带；导入按平台 + 分区合并。
    bundle.categoryFavorites = loadCategoryFavorites().map((item) => ({
      platform: item.platform,
      parentId: item.parentId || '',
      subId: String(item.subId ?? ''),
      name: item.name || '',
      parentName: item.parentName || '',
      pic: item.pic || '',
      addedAt: Number(item.addedAt) || 0,
    }));
  }

  // 屏蔽主播：按同步内容开关决定带不带；不带时对端保持自己的列表。
  if (includeBlocked) {
    bundle.blocked = loadBlocked().map((item) => ({
      platform: item.platform,
      name: item.name || '',
      roomId: item.roomId || '',
      avatar: item.avatar || '',
      cover: item.cover || '',
      blockedAt: Number(item.blockedAt) || 0,
    }));
  }

  // 关闭时整段不写，导入侧据此保持本机原样。
  if (includeHistory) {
    bundle.stats = loadStats();
    bundle.history = loadHistory().map((item) => ({
      platform: item.platform,
      roomId: String(item.room_id ?? ''),
      userName: item.user_name || '',
      title: item.title || '',
      face: item.cover || '',
      area: item.area || '',
      // 记录是哪台设备看的：统计按设备分开，对端也能标出设备名。
      device: item.device || '',
      updatedAt: Number(item.watched_at) || 0,
    }));
  }
  if (includeAccounts) {
    const accounts = collectAccounts();
    if (Object.keys(accounts).length) bundle.accounts = accounts;
  }
  // 设备表：只有 id 与名字，给统计页显示「哪台设备看过」。
  const devices = loadDeviceNames();
  if (Object.keys(devices).length) bundle.devices = devices;
  return bundle;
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
export function importData(data, mode = 'merge') {
  const format = detectFormat(data);
  if (!format) throw new Error('无法识别的文件格式');
  if (format === 'starveil-backup') {
    return importBundle(
      {
        settings: data.settings,
        follow: data.follows,
        history: data.history,
        // 旧备份包没有这两段：取不到就跳过，不覆盖本机。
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

/// 分组名缺省时归到「默认」，空值与旧导出里的「全部」都合并过去。
function normalizeTag(tag) {
  const text = String(tag ?? '').trim();
  if (!text || text === '全部' || text === '默认') return '默认';
  return text;
}

// ------------------------------------------------------------ 中立包 / 本机备份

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

function importBundle(data, options = {}) {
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
      if (!ENABLED_PLATFORMS.includes(platform)) {
        skipped[platform] = (skipped[platform] || 0) + 1;
        continue;
      }
      const key = followKey(platform, roomId);
      const base = followMap.get(key) || {};
      // 多标签包直接取 tags；只认单标签的包按 tag 转换，缺省沿用本机已有标签。
      let tags;
      if (Array.isArray(item.tags)) {
        tags = [...new Set(item.tags.map((tag) => String(tag).trim()).filter(Boolean))];
      } else {
        const tag = normalizeTag(item.tag || base.tag);
        tags = tag === '默认' ? followTagsOf(base) : [tag];
      }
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
        tag: tags[0] || '默认',
        tags,
        starred: item.starred === undefined ? Boolean(base.starred) : Boolean(item.starred),
        added_at: Number(item.addedAt) || Number(item.added_at) || Number(base.added_at) || Date.now(),
        clicks: Number(item.clicks) || Number(base.clicks) || 0,
        lastVisit: Number(item.lastVisit) || Number(base.lastVisit) || 0,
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
      if (!ENABLED_PLATFORMS.includes(platform)) {
        skipped[platform] = (skipped[platform] || 0) + 1;
        continue;
      }
      const key = followKey(platform, roomId);
      const base = historyMap.get(key) || {};
      historyMap.set(key, {
        ...base,
        platform,
        room_id: roomId,
        title: item.title || item.userName || item.user_name || base.title || '',
        user_name: item.userName || item.user_name || base.user_name || '',
        cover: canonicalImage(item.face || item.cover || base.cover || ''),
        online: Number(item.online) || Number(base.online) || 0,
        area: item.area || base.area || '',
        device: item.device || base.device || '',
        watched_at: Number(item.updatedAt) || Number(item.watched_at) || Number(base.watched_at) || 0,
      });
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
      // 旧包只有一个全局色，落到包里那套皮肤下。
      const legacyAccent = sanitizeAccent(patch.appearance.accent);
      if (legacyAccent && patch.appearance.accentSource === 'user') {
        const skinId = String(patch.appearance.skin || state.settings.appearance.skin);
        if (hasSkin(skinId)) accents[skinId] = legacyAccent;
      }
      delete patch.appearance.accent;
      delete patch.appearance.accentSource;
      if (Object.keys(accents).length) patch.appearance.accents = accents;
      else delete patch.appearance.accents;
    }
    // 已废弃字段统一丢掉，与加载时的保底同一份表。
    dropDeprecated(patch);
    if (patch.danmaku && typeof patch.danmaku === 'object') {
      // 发送相关开关与解锁状态只属于本机，包里的值不采用。
      delete patch.danmaku.sendUnlocked;
      delete patch.danmaku.sendEnabled;
      delete patch.danmaku.localSend;
      if (patch.danmaku.fps === 30) patch.danmaku.fps = 60;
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
      // 同步通道配置只属于本机：旧包可能带着对端的 WebDAV 地址与内容开关，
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
    statsCount = mergeStats(data.stats, { replace });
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
