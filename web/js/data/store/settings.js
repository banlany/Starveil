// 设置：默认值、迁移、落盘与按路径读写；外观字段的落点在这里，应用到 DOM 在 theme.js。
import { getSkin, skinAccent, DEFAULT_SKIN_ID } from '../../theme/registry.js';
import { FONT_SCALES, sanitizeOverrides } from '../../theme/overrides.js';
import { defaultMotion, sanitizeMotion } from '../../core/motion.js';
import { normalizeSpeed } from '../../danmaku/config.js';
import { state } from './state.js';
import { applyTheme, resolveAccentValue } from './theme.js';

const SETTINGS_KEY = 'simple-live.settings.v2';
// 一次性迁移记录：做完就不再按旧默认值覆盖用户的选择。
const MIGRATIONS_KEY = 'starveil.migrations.v1';
// 卡片尺寸档位，与 pages-tail.css 里 body[data-card-size] 的三档对应。
export const CARD_SIZES = ['small', 'medium', 'large'];

/// 已废弃的字段：段名 → 键名，空段名表示顶层。加载时统一清掉。
const DROPPED_KEYS = {
  '': ['dynamicColor'],
  appearance: ['accent', 'accentSource', 'dynamicColor', 'density'],
  home: ['cardSize'],
  live: ['autoFullscreen'],
  chat: ['showScGift'],
  danmaku: ['blockUsers'],
  player: ['hardwareDecode', 'highPerformanceGpu', 'showStats'],
  other: ['log'],
};

export const DEFAULT_SETTINGS = {
  theme: 'dark',
  // 顶层只是镜像，saveSettings 每次从 appearance 回填。
  accent: skinAccent(DEFAULT_SKIN_ID),
  disclaimerAccepted: false,
  firstRun: true,
  home: {
    platform: 'bilibili',
    // 回到首页时是否自动换一批推荐，默认关闭：列表只在用户点刷新时重新请求。
    autoRefresh: false,
    showMore: true,
  },
  appearance: {
    // 皮肤：配色风格，独立于明暗。清单见 web/js/theme/registry.js。
    skin: DEFAULT_SKIN_ID,
    theme: 'dark',
    // 主题色按皮肤各记一份，键为皮肤 id；缺省表示跟随该皮肤的默认色。
    accents: {},
    // 卡片尺寸：small / medium / large，写进 body[data-card-size]，管网格卡片宽度。
    cardSize: 'medium',
    // 界面字号：small / normal / large / xlarge，写进 --font-scale，只缩放文字。
    fontSize: 'normal',
    // 界面动效档位：full / reduced / off，首次启动跟随系统偏好。
    motion: defaultMotion(),
    // 用户覆盖的皮肤变量，键为变量名，只存改过的项。
    overrides: {},
    // 高级外观总开关；关闭时不应用 overrides，皮肤锁死时同样不应用。
    overridesEnabled: true,
    // 界面字体家族名；空串表示用皮肤自带的字体栈。皮肤锁定字体时不生效。
    font: '',
    // 仅移动端生效：auto / portrait / landscape（桌面端命令是空实现）。
    orientation: 'auto',
    // 全屏时按重力选正向或反向横屏；关闭后沿用屏幕方向设置。
    gravityRotation: true,
  },
  player: {
    autoFullscreen: false,
    rememberQuality: true,
    // 默认清晰度：auto / highest / fullhd / hd / sd / smooth；开启「记住清晰度」时以记住的为准。
    defaultQuality: 'auto',
    // 图形设备：auto 跟随系统 / low 核显 / high 独显 / off 软件渲染。仅 Windows 生效，重启后应用。
    gpu: 'auto',
    muteOnStart: false,
    autoSwitchLine: true,
    autoRefresh: true,
    // 缓冲档位：low 低延迟 / normal 标准（见 player-buffer.js）。
    buffer: 'normal',
    scaleMode: 'contain',
    forceHttps: true,
    superChatOverlay: false,
    superChatAutoRemove: true,
    // 悬浮层新卡的初始折叠状态。
    superChatFold: true,
    // 浮动卡停留时长按金额落在 [12s, superChatMax]，与平台到期时间无关。
    superChatBalance: true,
    // 均衡化时的上限（秒），档位 15 / 20 / 30 / 60。
    superChatMax: 30,
  },
  live: {
    // 进入直播间自动全屏。
    autoSwitchNext: false,
    allowBackground: true,
    gesture: true,
    // 桌面滚轮每格增减的音量百分比。
    wheelStep: 10,
    hideDanmakuOnMinimize: false,
  },
  danmaku: {
    enabled: true,
    area: 40, // 顶部显示区域，占播放器高度百分比
    lines: 10,
    font: 20,
    // 弹幕字体家族名；空串表示跟随界面字体。
    fontFamily: '',
    weight: 700,
    speed: 'normal', // 滚动速度档位：slowest / slow / normal / fast / fastest
    opacity: 95,
    stroke: true,
    strokeWidth: 2,
    // 弹幕帧率上限，0 表示跟随屏幕。
    fps: 0,
    emoji: true,
    // 大表情占几行（1~5），同时决定绘制高度与占用的轨道数。
    bigEmojiLines: 2,
    // 按内容去重，默认关闭。
    dedupe: false,
    dedupeMode: 'content',
    dedupeWindow: 10,
    dedupeStep: 2,
    // 重复弹幕合并：同一条只上一次屏并标 ×N；开启时不丢弃条目，过滤步长不参与。
    merge: false,
    block: false,
    blockKeywords: '',
    safeTop: 8,
    safeBottom: 8,
    perf: 'balanced',
    // 挤不下时弹幕在队列里最多等待的毫秒数，超时丢弃。
    queueWait: 1200,
    // 渲染后端：auto 依次尝试 DOM 合成、WebGPU、Canvas 2D。
    renderer: 'auto',
    // 位图缓存条数；0 表示按性能档位取默认值。
    texCache: 0,
    // 本地弹幕：所有平台的聊天栏都给输入框，发出的内容只进本机弹幕层与聊天区。
    localSend: false,
    // 发送弹幕默认关闭：写操作会用账号 Cookie，让用户主动开启。
    sendEnabled: false,
    // 发送弹幕的解锁结果；设置项在解锁前不显示。
    sendUnlocked: false,
  },
  chat: {
    // 本次进房保留的聊天消息条数，翻记录用；越少越省内存。
    maxMessages: 10000,
    // 聊天区是否插入 SC、舰长 / 钻粉播报行；SC 页签、浮动卡与弹幕层不受影响。
    showScInChat: true,
  },
  follow: {
    // 进入关注页时是否自动刷新直播状态，默认关闭。
    autoRefresh: false,
    // 启动应用时是否自动刷新一次关注状态，默认关闭。
    refreshOnLaunch: false,
    threads: 0,
    pageSize: 200,
    // 关注页排序窗口（天），只算本机。7 = 近 7 天，0 = 全部记录。
    sortWindow: 7,
  },
  sync: {
    // 同步包是否包含关注/书签、观看记录、弹幕显示设置、屏蔽词、屏蔽主播、外观与登录信息（Cookie）。
    includeFollows: true,
    includeHistory: true,
    includeDanmaku: true,
    includeShield: true,
    includeAppearance: true,
    includeAccounts: false,
    // 屏蔽主播：随包同步，换机后不用重新一个个拉黑。
    includeBlocked: true,
    // WebDAV 配置；密码明文存于本机 localStorage。
    webdav: {
      url: '',
      path: 'starveil-sync.json',
      username: '',
      password: '',
      insecureTls: false,
      autoPull: false,
    },
    lastSyncAt: 0,
  },
  other: {
    rememberWindow: true,
    // 自绘标题栏；关闭后改用系统标题栏。仅桌面端。
    customTitlebar: true,
    // 内存管理等级：normal 资源页保留 10 分钟，low 缩到 1 分钟。
    memoryLevel: 'normal',
  },
};

/// 重复合并与重复过滤互斥，判定模式只留「按内容」「按用户」两档：
/// 两个开关都开时留合并，判定模式有无法识别的值时落到「按内容」。
export function normalizeRepeat(config) {
  if (!config) return config;
  if (config.merge) config.dedupe = false;
  if (config.dedupeMode !== 'content' && config.dedupeMode !== 'user') config.dedupeMode = 'content';
  return config;
}

/// 深合并：对象逐层递归，其它类型（含数组、null）直接覆盖。
export function merge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const output = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    // null 不覆盖已有的对象段，避免读字段时抛 TypeError。
    if (value === null && base[key] && typeof base[key] === 'object') continue;
    if (value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object') {
      output[key] = merge(base[key], value);
    } else {
      output[key] = value;
    }
  }
  return output;
}

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/// 旧版本默认值的修正。跑过一次就记下来，用户之后怎么选都按用户的来。
function migrateSettings(settings) {
  let done = {};
  try {
    done = JSON.parse(localStorage.getItem(MIGRATIONS_KEY) || '{}');
  } catch {
    done = {};
  }
  let changed = false;
  // 「回到首页时自动刷新」改为默认关闭：旧配置里的 true 来自当时的默认值。
  if (!done.autoRefreshDefaultOff) {
    if (settings.home?.autoRefresh === true) settings.home.autoRefresh = false;
    done.autoRefreshDefaultOff = true;
    changed = true;
  }
  if (changed) localStorage.setItem(MIGRATIONS_KEY, JSON.stringify(done));
  return settings;
}
/// 丢掉已废弃的字段：加载与导入共用，旧键不会随备份再传出去。
export function dropDeprecated(settings) {
  for (const [section, keys] of Object.entries(DROPPED_KEYS)) {
    const target = section ? settings?.[section] : settings;
    if (!target || typeof target !== 'object') continue;
    for (const key of keys) delete target[key];
  }
  return settings;
}

export function loadSettings() {
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
  } catch {
    stored = {};
  }
  const settings = merge(clone(DEFAULT_SETTINGS), stored);
  // 脏数据（整段被写成标量）会让后面读字段抛错、界面直接白屏，逐段回落到默认值。
  for (const key of ['home', 'appearance', 'player', 'live', 'danmaku', 'chat', 'follow', 'sync', 'other']) {
    const value = settings[key];
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      settings[key] = clone(DEFAULT_SETTINGS[key] ?? {});
    }
  }
  // 认不出的整段丢掉：已经删掉的功能不会再留在设置里，也不会跟着备份传出去。
  for (const key of Object.keys(settings)) {
    if (!(key in DEFAULT_SETTINGS)) delete settings[key];
  }
  // 保底一：字段还在、值对不上的，回落到默认值。
  // 顶层 theme 只在 appearance 缺这一项时回退。
  if (stored.theme && !stored.appearance?.theme) {
    settings.appearance.theme = stored.theme;
  }
  settings.danmaku.speed = normalizeSpeed(settings.danmaku.speed);
  // 皮肤 id 认不出来就回到默认皮肤。
  if (!stored.appearance?.skin) settings.appearance.skin = DEFAULT_SKIN_ID;
  settings.appearance.skin = getSkin(settings.appearance.skin).id;
  settings.appearance.overrides = sanitizeOverrides(settings.appearance.overrides);
  settings.appearance.motion = sanitizeMotion(settings.appearance.motion, defaultMotion());
  // 主题色按皮肤各存一份；旧版的全局自选色落到当前皮肤下。
  const appearance = settings.appearance;
  if (!appearance.accents || typeof appearance.accents !== 'object' || Array.isArray(appearance.accents)) {
    appearance.accents = {};
  }
  const legacy = stored.appearance || {};
  const legacyAccent = legacy.accent || stored.accent;
  const legacyFollow = legacy.accentSource
    ? legacy.accentSource !== 'user'
    : !legacyAccent || legacyAccent.toLowerCase() === skinAccent(appearance.skin).toLowerCase();
  if (legacyAccent && !legacyFollow) appearance.accents[appearance.skin] ||= legacyAccent;
  // 30 帧上限已移除，落到 60 帧；缓冲档位只留低延迟与标准。
  if (settings.danmaku?.fps === 30) settings.danmaku.fps = 60;
  if (settings.player?.buffer !== 'low') settings.player.buffer = 'normal';
  // 自动全屏从 live 段搬到 player 段。
  if (stored.live?.autoFullscreen === true && stored.player?.autoFullscreen === undefined) {
    settings.player.autoFullscreen = true;
  }
  // 重复合并与重复过滤互斥，判定模式归到两档。
  normalizeRepeat(settings.danmaku);
  // 卡片尺寸从 home 段搬到 appearance 段；旧值照搬，之后只留一处。
  if (stored.home?.cardSize && !stored.appearance?.cardSize) {
    settings.appearance.cardSize = stored.home.cardSize;
  }
  if (!CARD_SIZES.includes(settings.appearance.cardSize)) settings.appearance.cardSize = 'medium';
  if (!(settings.appearance.fontSize in FONT_SCALES)) settings.appearance.fontSize = 'normal';
  // 保底二：认不出的字段名逐个丢掉，避免旧键随备份再扩散。
  dropDeprecated(settings);
  return migrateSettings(settings);
}

export function saveSettings() {
  // 顶层 theme/accent 只当镜像：每次落盘从 appearance 回填，保证两条路径一致。
  const appearance = state.settings?.appearance;
  if (appearance) {
    state.settings.theme = appearance.theme;
    state.settings.accent = resolveAccentValue(getSkin(appearance.skin), appearance);
  }
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
}

export function getSetting(path, fallback = undefined) {
  let node = state.settings;
  for (const part of path.split('.')) {
    if (!node || typeof node !== 'object' || !(part in node)) return fallback;
    node = node[part];
  }
  return node ?? fallback;
}

export function setSetting(path, value) {
  const parts = path.split('.');
  let node = state.settings;
  for (let index = 0; index < parts.length - 1; index += 1) {
    if (!node[parts[index]] || typeof node[parts[index]] !== 'object') node[parts[index]] = {};
    node = node[parts[index]];
  }
  node[parts.at(-1)] = value;
  saveSettings();
  // 只有外观类设置触发 applyTheme 重算样式。
  if (path.startsWith('appearance.')) applyTheme();
  return value;
}

export function resetSettings() {
  state.settings = clone(DEFAULT_SETTINGS);
  saveSettings();
  applyTheme();
}
