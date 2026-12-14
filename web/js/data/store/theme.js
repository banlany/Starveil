// 皮肤与外观：切换样式表、图标表与变量层，把设置落到 <html>。
import { api } from '../api/index.js';
import { setIconOverrides } from '../../ui/icons.js';
import { IS_MOBILE } from '../../core/platform.js';
import {
  accentForMode,
  getSkin,
  skinAccent,
  skinAllowsAccent,
  skinAllowsFont,
  skinAllowsOverrides,
  skinBase,
  skinHref,
  skinModes,
} from '../../theme/registry.js';
import { fontScaleOf, resolvedOverrides } from '../../theme/overrides.js';
import { defaultMotion, sanitizeMotion } from '../../core/motion.js';
import { packCss } from '../../theme/pack.js';
import { state } from './state.js';
import { CARD_SIZES, saveSettings } from './settings.js';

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
export function resolveAccentValue(skin, appearance) {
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
  barTheme = effective;
  barColor = bg;
  syncSystemBar();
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

/// 安卓系统栏配色：常态跟随 --bg，直播间换成 --room-status-bar（深色档）。
let lastSystemBar = '';
let barTheme = 'dark';
let barColor = '';
let roomBar = false;

/// 外壳在进出直播间时调用：顶部那条始终是深色底，图标用浅色。
export function setRoomSystemBar(on) {
  if (roomBar === on) return;
  roomBar = on;
  syncSystemBar();
}

function syncSystemBar() {
  if (!IS_MOBILE || !barColor) return;
  const light = barTheme === 'light';
  const color = roomBar ? readVar('--room-status-bar') || barColor : barColor;
  const statusLight = roomBar ? false : light;
  const key = `${color}:${light}:${statusLight}`;
  if (key === lastSystemBar) return;
  lastSystemBar = key;
  api.setSystemBar(color, light, statusLight).catch(() => {});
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
