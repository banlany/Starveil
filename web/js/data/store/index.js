// 本地状态与持久化：设置、关注、观看记录、搜索历史。
import { api, canonicalImage, roomUrl } from '../api.js';
import { setIconOverrides } from '../../ui/icons.js';
import { IS_MOBILE } from '../../core/platform.js';
import { normalizeSpeed } from '../../danmaku/config.js';
import { DEFAULT_SKIN_ID, SKINS, accentForMode, getSkin, skinAccent, skinAllowsAccent, skinAllowsFont, skinAllowsOverrides, skinBase, skinHref, skinModes } from '../../theme/registry.js';
import { FONT_SCALES, fontScaleOf, resolvedOverrides, sanitizeOverrides } from '../../theme/overrides.js';
import { defaultMotion, sanitizeMotion } from '../../core/motion.js';
import { loadSkinPacks, packCss } from '../../theme/pack.js';
import { deviceLabel, localDeviceId } from '../device.js';

// 注册本机皮肤包，loadSettings() 里校验 appearance.skin 时才能认出它们。
loadSkinPacks();

const SETTINGS_KEY = 'simple-live.settings.v2';
// 一次性迁移记录：做完就不再按旧默认值覆盖用户的选择。
const MIGRATIONS_KEY = 'starveil.migrations.v1';
const FOLLOW_KEY = 'simple-live.follow.v2';
const FOLLOW_TAGS_KEY = 'simple-live.follow-tags.v1';
const HISTORY_KEY = 'simple-live.history.v2';
const SEARCH_KEY = 'simple-live.search.v2';
const STATS_KEY = 'simple-live.stats.v2';
const LOGIN_PREFIX = 'simple-live.login.v1.';
// 卡片尺寸档位，与 pages-tail.css 里 body[data-card-size] 的三档对应。
const CARD_SIZES = ['small', 'medium', 'large'];

/// 已废弃的字段：段名 → 键名，空段名表示顶层。加载时统一清掉。
const DROPPED_KEYS = {
  '': ['dynamicColor'],
  appearance: ['accent', 'accentSource', 'dynamicColor', 'density'],
  home: ['cardSize'],
  live: ['autoFullscreen'],
  danmaku: ['blockUsers'],
  player: ['hardwareDecode', 'highPerformanceGpu', 'showStats'],
  other: ['log'],
};

/// 观看记录上限；导入 dart profile 时历史可能超过一千条。
export const HISTORY_LIMIT = 2000;

export function loadLogin(platform) {
  try {
    return JSON.parse(localStorage.getItem(LOGIN_PREFIX + platform) || 'null');
  } catch {
    return null;
  }
}

export function saveLogin(platform, data) {
  localStorage.setItem(LOGIN_PREFIX + platform, JSON.stringify(data));
}

/// 参与备份/同步的登录平台，须与设置页 canLogin 的平台一致。
export const ACCOUNT_PLATFORMS = ['bilibili', 'douyu', 'douyin', 'kuaishou'];

/// 收集本机已登录的平台，供“导出备份”使用。
export function collectAccounts() {
  const accounts = {};
  for (const platform of ACCOUNT_PLATFORMS) {
    const login = loadLogin(platform);
    if (login?.cookie) accounts[platform] = login;
  }
  return accounts;
}

export function clearLogin(platform) {
  localStorage.removeItem(LOGIN_PREFIX + platform);
}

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
    // 浮动卡停留时长按金额落在 [8s, superChatMax]，与平台到期时间无关。
    superChatBalance: true,
    // 均衡化时的上限（秒）。只有 15 / 20 两档。
    superChatMax: 20,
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

export const state = {
  page: 'home',
  platform: 'bilibili',
  previous: null,
  detailKey: null,
  // 每个平台各留一份列表数据：切平台、进出二级页都不清空，切回来内容还在。
  homes: {},
  categories: {},
  // platform 为 'all' 时同时搜所有平台的直播间与主播。
  search: { keyword: '', mode: 'room', platform: 'all', results: [], anchors: [], loading: false, error: '', recent: loadSearch() },
  room: null,
  // 关注页筛选条件：标签 + 状态/平台 + 关键词。
  followFilter: { status: 'all', platforms: [], tags: [], keyword: '' },
  followView: 'grid',
  // 分类页视图：favorites 书签 / platform 平台分类树。
  categoryView: 'favorites',
  history: loadHistory(),
  settings: loadSettings(),
  unlistenDanmaku: null,
  unlistenDanmakuStatus: null,
};

// 迁移结果立即落盘：旧版的 appearance.accent / accentSource 不再留在存储里。
saveSettings();

/// 某个平台的首页数据槽（没有就新建）。
export function homeSlot(platform = state.platform) {
  if (!state.homes[platform]) {
    state.homes[platform] = { platform, items: [], page: 0, loading: false, done: false, error: '', loadedAt: 0 };
  }
  return state.homes[platform];
}

/// 某个平台的分类数据槽（没有就新建）。
export function categorySlot(platform = state.platform) {
  if (!state.categories[platform]) {
    state.categories[platform] = { platform, tree: [], expanded: {}, loading: false, error: '' };
  }
  return state.categories[platform];
}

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

function loadSettings() {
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

/// 皮肤清单：设置页只读，不要在别处再维护一份。
export { SKINS };

/// 写入当前皮肤的主题色；`followSkin` 为真表示回到这套皮肤的默认色。
export function setAccent(color, followSkin = false) {
  const appearance = state.settings.appearance;
  if (!appearance.accents || typeof appearance.accents !== 'object') appearance.accents = {};
  const skinId = currentSkin().id;
  if (followSkin) delete appearance.accents[skinId];
  else appearance.accents[skinId] = color;
  saveSettings();
  applyTheme();
}

/// 写入或清除单个覆盖项；清除后回到皮肤自带值。
export function setOverride(key, value) {
  const appearance = state.settings.appearance;
  if (!appearance.overrides || typeof appearance.overrides !== 'object') appearance.overrides = {};
  if (value === null || value === undefined) delete appearance.overrides[key];
  else appearance.overrides[key] = value;
  saveSettings();
  applyTheme();
}

/// 当前生效的皮肤定义。
export function currentSkin() {
  return getSkin(state.settings.appearance?.skin);
}

/// 皮肤实际使用的主题色原值：皮肤锁定主题色时忽略自选色。
function resolveAccentValue(skin, appearance) {
  const picked = appearance.accents?.[skin.id];
  return picked && skinAllowsAccent(skin.id) ? picked : skinAccent(skin.id);
}

/// 某套皮肤记着的主题色原值（不换算明暗档），设置页的皮肤色点用。
export function skinAccentValue(skinId) {
  return resolveAccentValue(getSkin(skinId), state.settings.appearance || {});
}

/// 当前皮肤正在用的主题色原值（不换算明暗档）。
export function currentAccentValue() {
  return resolveAccentValue(currentSkin(), state.settings.appearance || {});
}

/// 皮肤是否锁死了明暗（只提供一套配色）。
export function skinLockedMode() {
  const modes = skinModes(currentSkin().id);
  return modes.length === 1 ? modes[0] : '';
}

/// 切皮肤：换样式表与图标表，最后交给 applyTheme 重算。
export async function applySkin(id) {
  const skin = getSkin(id);
  const appearance = state.settings.appearance;
  appearance.skin = skin.id;
  // 先等新样式表落地：切完立刻重画设置页的话，读到的还是上一套皮肤的取值。
  await swapSkinStyle(skin);
  // 图标先换好再重画：反过来的话调用方拿到的还是上一套皮肤的图形。
  await loadSkinIcons(skin.id);
  iconSkinId = skin.id;
  saveSettings();
  applyTheme();
  return skin;
}

/// 换皮肤样式表并等它生效；href 已经是目标地址时不重复加载。
function swapSkinStyle(skin) {
  const link = document.getElementById('skin-css');
  if (!link || link.getAttribute('href') === skinHref(skin.id)) {
    ensureSkinStyle(skin);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      resolve();
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      link.removeEventListener('load', finish);
      link.removeEventListener('error', finish);
      // link 的 load 早于样式计算完成，让一帧；后台标签页 rAF 不跑，留个计时兜底。
      requestAnimationFrame(release);
      setTimeout(release, 80);
    };
    link.addEventListener('load', finish);
    link.addEventListener('error', finish);
    ensureSkinStyle(skin);
    // 样式表已在缓存里时可能不触发 load，兜底放行。
    setTimeout(finish, 600);
  });
}

/// 加载皮肤图标覆盖表；失败时退回基础表。
export async function loadSkinIcons(id = currentSkin().id) {
  const skin = getSkin(id);
  if (skin.icons && typeof skin.icons === 'object') {
    setIconOverrides(skin.icons, 'pack');
    return;
  }
  setIconOverrides(null, 'pack');
  if (!skin.icons) {
    setIconOverrides(null);
    return;
  }
  try {
    const mod = await import(`../../theme/icons-${skin.id}.js`);
    setIconOverrides(mod.ICON_PATHS || mod.default || null);
  } catch (error) {
    console.warn('皮肤图标表加载失败，沿用默认图标：', skin.id, error);
    setIconOverrides(null);
  }
}

/// 内置皮肤只换 link；皮肤包另注入差异变量的 style，紧跟在基底样式表之后。
function ensureSkinStyle(skin) {
  const href = skinHref(skin.id);
  let link = document.getElementById('skin-css');
  if (!link) {
    link = document.createElement('link');
    link.id = 'skin-css';
    link.rel = 'stylesheet';
    const first = document.querySelector('link[rel="stylesheet"]');
    document.head.insertBefore(link, first || null);
  }
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);

  let style = document.getElementById('skin-pack-css');
  if (skin.base) {
    const css = packCss(skin);
    if (!style) {
      style = document.createElement('style');
      style.id = 'skin-pack-css';
      link.after(style);
    }
    if (style.textContent !== css) style.textContent = css;
  } else if (style) {
    style.remove();
  }
}

/// 把皮肤的变量真正落到 `<html>` 上：皮肤 → 明暗 → 强调色。
/// applyTheme 也要换图标：导入数据、恢复默认会直接改外观段，绕过 applySkin。
let iconSkinId = '';
function syncSkinIcons(skin) {
  if (iconSkinId === skin.id) return;
  iconSkinId = skin.id;
  void loadSkinIcons(skin.id);
}

export function applyTheme() {
  const appearance = state.settings.appearance || {};
  const skin = getSkin(appearance.skin);
  const modes = skinModes(skin.id);
  const mode = appearance.theme || 'dark';
  const systemLight = window.matchMedia?.('(prefers-color-scheme: light)').matches;
  let effective = mode === 'system' ? (systemLight ? 'light' : 'dark') : mode;
  // 皮肤只提供一套配色时以皮肤为准：设置里存着浅色也不能把皮肤渲染成深色。
  if (!modes.includes(effective)) effective = modes[0];

  const root = document.documentElement;
  const base = skinBase(skin);
  if (root.dataset.skin !== base) root.dataset.skin = base;
  if (skin.base) root.dataset.skinPack = skin.id;
  else delete root.dataset.skinPack;
  root.dataset.theme = effective;
  root.dataset.themeMode = mode;
  root.dataset.motion = sanitizeMotion(appearance.motion, defaultMotion());
  ensureSkinStyle(skin);
  syncSkinIcons(skin);

  // 存原值，落到 DOM 时按当前明暗档换算。
  const accent = accentForMode(skin.id, resolveAccentValue(skin, appearance), effective);
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-soft', `color-mix(in srgb, ${accent} ${effective === 'light' ? 18 : 16}%, transparent)`);
  // 压在强调色上的文字颜色，每次 applyTheme 重算。
  root.style.setProperty('--accent-on', isLightColor(accent) ? '#15151b' : '#ffffff');

  // 变量覆盖层：用户覆盖值优先，inline style 高于 skin.css。
  const overrides = resolvedOverrides(appearance, !skinAllowsOverrides(skin.id));
  applyOverrideVars(overrides);

  // 字号档位独立于皮肤：皮肤锁死形状与间距时，字号仍可调。
  const fontScale = String(fontScaleOf(appearance.fontSize));
  root.style.setProperty('--font-scale', fontScale);

  // 卡片尺寸写进 body，网格按 data-card-size 换列宽。
  if (document.body) {
    document.body.dataset.cardSize = CARD_SIZES.includes(appearance.cardSize) ? appearance.cardSize : 'medium';
  }

  // 皮肤锁定字体时清掉覆盖，切回开放的皮肤再恢复原值。
  const userFont = skinAllowsFont(skin.id) ? String(appearance.font || '').trim() : '';
  if (userFont) root.style.setProperty('--font-user', `"${userFont}", var(--font)`);
  else root.style.removeProperty('--font-user');

  // 标题栏底色与安卓系统栏跟随 --bg；取不到值时不设置。
  const bg = readVar('--bg');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (bg && meta) meta.setAttribute('content', bg);
  if (bg) syncSystemBar(effective, bg);
  rememberBootPaint(effective, skin, { ...overrides, '--font-scale': fontScale }, root.dataset.motion);
  window.dispatchEvent(new CustomEvent('simple-live:theme'));
}

/// 覆盖层注入：清掉上一轮有、这一轮没有的键，其余写入 inline style。
let lastOverrideKeys = [];

function applyOverrideVars(vars) {
  const root = document.documentElement;
  for (const key of lastOverrideKeys) {
    if (!(key in vars)) root.style.removeProperty(key);
  }
  for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value);
  lastOverrideKeys = Object.keys(vars);
}

/// 读一个 CSS 变量的当前计算值（皮肤文件是唯一来源）。
function readVar(name) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || '';
}

/// 安卓系统栏跟随 --bg；仅移动端调用。
let lastSystemBar = '';

function syncSystemBar(effective, color) {
  if (!IS_MOBILE) return;
  const key = `${effective}:${color}`;
  if (key === lastSystemBar) return;
  lastSystemBar = key;
  api.setSystemBar(color, effective === 'light').catch(() => {});
}

/// 首帧预涂缓存（theme / 基底皮肤 / 皮肤包 CSS / overrides / motion），不参与备份与同步。
const BOOT_KEY = 'starveil.boot.v1';

function rememberBootPaint(theme, skin, overrides = {}, motion = 'full') {
  try {
    const prev = localStorage.getItem(BOOT_KEY);
    const pack = skin.base ? { id: skin.id, css: packCss(skin) } : null;
    const next = JSON.stringify({ theme, skin: skinBase(skin), pack, overrides, motion });
    if (prev !== next) localStorage.setItem(BOOT_KEY, next);
  } catch {
    /* 隐私模式/配额满：只是丢一次预涂，不影响功能 */
  }
}

export function toggleTheme() {
  const modes = skinModes(currentSkin().id);
  const order = modes.length > 1 ? ['dark', 'light', 'system'] : modes;
  const current = state.settings.appearance?.theme || 'dark';
  const next = order[(order.indexOf(current) + 1) % order.length] || order[0];
  state.settings.appearance.theme = next;
  state.settings.theme = next;
  saveSettings();
  applyTheme();
  return next;
}

/// 把 CSS 颜色规范化成 RGB 通道；canvas 不认的值保留上一次的哨兵色。
let colorCtx = null;

function colorChannels(value) {
  if (!colorCtx) colorCtx = document.createElement('canvas').getContext('2d');
  if (!colorCtx) return null;
  colorCtx.fillStyle = '#000000';
  colorCtx.fillStyle = String(value);
  const normalized = colorCtx.fillStyle;
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(normalized);
  if (hex) {
    return [0, 2, 4].map((offset) => parseInt(hex[1].slice(offset, offset + 2), 16));
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(normalized);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/// 是否需要用深色文字：按 WCAG 相对亮度判断，阈值 0.40。
function isLightColor(value) {
  const channels = colorChannels(value);
  if (!channels) return false;
  const channel = (v) => {
    const ratio = v / 255;
    return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = channels.map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4;
}

// ---------------------------------------------------------------- 关注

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

// ---------------------------------------------------------------- 历史

export function loadHistory() {
  try {
    const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function recordHistory(room) {
  const list = loadHistory();
  const key = followKey(room.platform, room.room_id);
  const filtered = list.filter((item) => followKey(item.platform, item.room_id) !== key);
  filtered.unshift({
    platform: room.platform,
    room_id: String(room.room_id),
    title: room.title || '',
    user_name: room.user_name || '',
    cover: canonicalImage(room.cover || ''),
    online: Number(room.online) || 0,
    area: room.area || '',
    // 设备 id 跟着记录走：同步到对端后，统计里能分开两台设备的数据。
    device: localDeviceId(),
    watched_at: Date.now(),
  });
  state.history = filtered.slice(0, HISTORY_LIMIT);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history));
  // 进房同时累加统计里的「点进次数」，两处数据保持一致。
  bumpStatsVisit(room);
}

export function saveHistory(list) {
  state.history = (Array.isArray(list) ? list : []).slice(0, HISTORY_LIMIT);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history));
  return state.history;
}

export function clearHistory() {
  state.history = [];
  localStorage.removeItem(HISTORY_KEY);
}

// ---------------------------------------------------------------- 观看统计
// 与 history 分开存；底层只记按天的累加值，周/月/年由展示层聚合。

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

/// 裁剪：先按天保留窗口，再按主播数上限淘汰最久没看的。
function trimStats(stats) {
  const cutoff = Date.now() - STATS_DAY_LIMIT * 86400000;
  for (const entry of Object.values(stats.rooms)) {
    for (const day of Object.keys(entry.daily || {})) {
      const timestamp = Date.parse(`${day}T00:00:00`);
      if (Number.isNaN(timestamp) || timestamp < cutoff) delete entry.daily[day];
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
function bumpStatsVisit(room) {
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
  const picked = new Set(Array.isArray(deviceIds) ? deviceIds : []);
  const activeDays = new Set();
  const rooms = [];
  let totalMs = 0;
  let totalVisits = 0;
  for (const entry of Object.values(stats.rooms)) {
    let ms = 0;
    let visits = 0;
    for (const [day, bucket] of Object.entries(entry.daily || {})) {
      const timestamp = Date.parse(`${day}T00:00:00`);
      if (Number.isNaN(timestamp) || timestamp < start) continue;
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
  const found = new Map();
  const bump = (id, ms, visits) => {
    const cell = found.get(id) || { ms: 0, visits: 0 };
    cell.ms += ms;
    cell.visits += visits;
    found.set(id, cell);
  };
  for (const entry of Object.values(stats.rooms)) {
    for (const [day, bucket] of Object.entries(entry.daily || {})) {
      const timestamp = Date.parse(`${day}T00:00:00`);
      if (Number.isNaN(timestamp) || timestamp < start) continue;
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
  const picked = new Set([localDeviceId()]);
  const result = new Map();
  const stats = loadStats();
  for (const [key, entry] of Object.entries(stats.rooms)) {
    let visits = 0;
    let ms = 0;
    for (const [day, bucket] of Object.entries(entry.daily || {})) {
      const timestamp = Date.parse(`${day}T00:00:00`);
      // 按「日」存的数据：cutoff 当天整天计入，否则近 N 天会少一天。
      if (Number.isNaN(timestamp)) continue;
      if (cutoff && timestamp + 86400000 <= cutoff) continue;
      const totals = dayTotals(bucket, picked);
      visits += totals.visits;
      ms += totals.ms;
    }
    if (!visits && !ms) continue;
    result.set(key, { score: followScore(visits, ms), visits, minutes: Math.round(ms / 60000) });
  }
  return result;
}

// ---------------------------------------------------------------- 搜索历史

function loadSearch() {
  try {
    const list = JSON.parse(localStorage.getItem(SEARCH_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function addSearchHistory(keyword) {
  const value = keyword.trim();
  if (!value) return;
  const list = [value, ...state.search.recent.filter((item) => item !== value)].slice(0, 12);
  state.search.recent = list;
  localStorage.setItem(SEARCH_KEY, JSON.stringify(list));
}

export function clearSearchHistory() {
  state.search.recent = [];
  localStorage.removeItem(SEARCH_KEY);
}

/// 导出/同步要用到的完整搜索历史（`state.search.recent` 与落盘同源，这里只是给调用方一份拷贝）。
export function loadSearchHistory() {
  return loadSearch();
}

/// 导入时合并搜索历史：本机顺序保留，对端独有的关键词追加在后面，仍按 12 条截断。
/// `replace` 为 true 时丢掉本机那份，只留对端的关键词。
export function mergeSearchHistory(list, options = {}) {
  const current = options.replace === true ? [] : loadSearch().slice();
  const seen = new Set(current);
  let added = 0;
  for (const item of Array.isArray(list) ? list : []) {
    const keyword = String(item ?? '').trim();
    if (!keyword || seen.has(keyword)) continue;
    seen.add(keyword);
    current.push(keyword);
    added += 1;
  }
  const cleaned = current.slice(0, 12);
  state.search.recent = cleaned;
  if (cleaned.length) localStorage.setItem(SEARCH_KEY, JSON.stringify(cleaned));
  else localStorage.removeItem(SEARCH_KEY);
  return added;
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
