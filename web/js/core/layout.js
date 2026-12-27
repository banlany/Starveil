// 横竖屏布局判定：移动端跟随系统方向，桌面按窗口宽度。
// 判定结果写到 <html> 的 is-portrait / is-landscape，CSS 与 JS 共用同一口径。
import { IS_MOBILE } from './platform.js';

/// 桌面窗口宽度低于此值时按竖屏布局，与手机竖屏共用一套界面。
export const PORTRAIT_MAX_WIDTH = 720;

const systemPortrait = window.matchMedia?.('(orientation: portrait)');
const listeners = new Set();

/// 当前是否为竖屏布局。
export function isPortraitLayout() {
  return IS_MOBILE ? Boolean(systemPortrait?.matches) : window.innerWidth < PORTRAIT_MAX_WIDTH;
}

/// 写入 <html> 的布局类。
function applyLayoutFlags() {
  const root = document.documentElement;
  const portrait = isPortraitLayout();
  root.classList.toggle('is-portrait', portrait);
  root.classList.toggle('is-landscape', !portrait);
  return portrait;
}

let lastPortrait = null;

function notify() {
  const portrait = applyLayoutFlags();
  if (portrait === lastPortrait) return;
  lastPortrait = portrait;
  for (const fn of [...listeners]) fn({ matches: portrait });
}

/// 与 MediaQueryList 同接口的竖屏查询：matches / addEventListener('change') / removeEventListener。
/// 直播间等处的横竖屏监听都用它，移动端与桌面窄窗行为一致。
export const portraitQuery = {
  get matches() {
    return isPortraitLayout();
  },
  addEventListener(type, fn) {
    if (type !== 'change' || typeof fn !== 'function') return;
    listeners.add(fn);
  },
  removeEventListener(type, fn) {
    if (type !== 'change') return;
    listeners.delete(fn);
  },
};

/// 启动时写入初始布局类并监听窗口变化。
export function initLayout() {
  lastPortrait = applyLayoutFlags();
  window.addEventListener('resize', notify);
  systemPortrait?.addEventListener?.('change', notify);
}
