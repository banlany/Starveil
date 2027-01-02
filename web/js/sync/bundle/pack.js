// 同步包导出：内容清单与打包。
import {
  ACCOUNT_PLATFORMS,
  clone,
  collectAccounts,
  DEFAULT_SETTINGS,
  followTagsOf,
  loadFollow,
  loadSearchHistory,
  loadStats,
  state,
} from '../../data/store/index.js';
import { loadBlocked, loadBlockedAreas } from '../../cards/blocked.js';
import { loadCategoryFavorites } from '../../cards/favorites.js';
import { loadDeviceNames } from '../../data/device.js';
import { BUNDLE_VERSION } from './version.js';

/// 清单里显示的平台名，只用于文案。真正决定带谁的是 store 的 ACCOUNT_PLATFORMS。
const PLATFORM_LABELS = {
  bilibili: '哔哩哔哩',
  douyu: '斗鱼',
  douyin: '抖音',
  kuaishou: '快手',
  huya: '虎牙',
};

/// 弹幕设置里的屏蔽词字段：屏蔽开关与词表。单独一个同步开关。
const SHIELD_KEYS = ['block', 'blockKeywords'];

/// 读当前设置里的同步取舍。默认值只来自 store 的 DEFAULT_SETTINGS.sync。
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

/// 同步包内容清单，设置页据此渲染说明；增删字段时同步修改。
export function bundleManifest() {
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
  if (includeBlocked) included.push('屏蔽主播与分区');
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
  if (!includeBlocked) excluded.unshift('屏蔽主播与分区（已关闭）');
  if (!includeDanmaku) excluded.unshift('弹幕显示设置（已关闭）');
  if (!includeHistory) excluded.unshift('观看记录与统计（已关闭）');
  if (!includeFollows) excluded.unshift('关注与分类书签（已关闭）');
  return { included, excluded };
}

/// 观看记录导出为中立结构；统计与历史共用设备表。
function historyEntries() {
  return state.history.map((item) => ({
    platform: item.platform,
    roomId: String(item.room_id ?? ''),
    userName: item.user_name || '',
    title: item.title || '',
    face: item.cover || '',
    avatar: item.avatar || '',
    area: item.area || '',
    // 记录是哪台设备看的：统计按设备分开，对端也能标出设备名。
    device: item.device || '',
    updatedAt: Number(item.watched_at) || 0,
  }));
}

/// 只带观看记录与设备表的同步包：局域网「同步观看记录」专用，不受同步内容开关影响。
export function buildHistoryBundle() {
  return {
    version: BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    history: historyEntries(),
    devices: loadDeviceNames(),
  };
}

/// 参与同步与导出的本机数据（中立格式，驼峰字段）。
/// `history` / `accounts` 由同步内容开关决定，关闭时整段不写。
export async function buildBundle() {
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
  // 音量增强是当前设备的听感设定，只存本机。
  delete settings.player?.volumeBoost;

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

  // 屏蔽主播与分区：按同步内容开关决定带不带；不带时对端保持自己的名单。
  // 主播名单只带识别所需的字段，不同步头像与封面。
  if (includeBlocked) {
    bundle.blocked = loadBlocked().map((item) => ({
      platform: item.platform,
      name: item.name || '',
      roomId: item.roomId || '',
      blockedAt: Number(item.blockedAt) || 0,
    }));
    bundle.blockedAreas = loadBlockedAreas().map((item) => ({
      platform: item.platform,
      area: item.area || '',
      blockedAt: Number(item.blockedAt) || 0,
    }));
  }

  // 关闭时整段不写，导入侧据此保持本机原样。
  if (includeHistory) {
    bundle.stats = await loadStats();
    bundle.history = historyEntries();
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
