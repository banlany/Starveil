// 自绘标题栏：拖拽、最小化/最大化/关闭、无边框窗口的边缘缩放热区。

import { macIcon, winIcon } from './icons.js';
import { IS_MOBILE } from '../core/platform.js';
import { currentSkin, getSetting } from '../data/store/index.js';
import { TITLEBAR_MODES } from '../theme/registry.js';

const windowApi = () => window.__TAURI__?.window;

let appWindow = null;
let maximized = false;
let wired = false;

function windowHandle() {
  if (appWindow) return appWindow;
  const api = windowApi();
  if (!api?.getCurrentWindow) return null;
  appWindow = api.getCurrentWindow();
  return appWindow;
}

/// 自绘标题栏开关：关闭时隐藏自绘标题栏与缩放热区，窗口边框交给系统绘制。
export function applyCustomTitlebar() {
  if (IS_MOBILE) {
    document.body.classList.add('no-titlebar');
    return;
  }
  const custom = getSetting('other.customTitlebar') !== false;
  document.body.classList.toggle('no-titlebar', !custom);
  const win = windowHandle();
  if (!win?.setDecorations) return;
  win.setDecorations(!custom).catch((error) => console.warn('切换窗口边框失败', error));
}

/// 窗口按钮形态取皮肤声明的枚举值，缺省为 Windows 右侧三键。
function titlebarMode() {
  const value = currentSkin()?.titlebar;
  return TITLEBAR_MODES.includes(value) ? value : 'windows';
}

/// 把窗口按钮图形画进按钮；线宽由 `.titlebar-btn .ico` 读 --icon-stroke-thin。
function paintControls(mode) {
  const paint = (id, parts) => {
    const button = document.getElementById(id);
    if (!button) return;
    button.innerHTML = parts.map(([name, className]) => macIcon(name, className)).join('');
  };
  if (mode === 'traffic') {
    // 红绿灯里的符号比 Windows 的更小更细：-、+、×，且不随最大化换形。
    paint('tb-min', [['min']]);
    paint('tb-max', [['zoom']]);
    paint('tb-close', [['close']]);
    return;
  }
  const paintWin = (id, parts) => {
    const button = document.getElementById(id);
    if (!button) return;
    button.innerHTML = parts.map(([name, className]) => winIcon(name, className)).join('');
  };
  paintWin('tb-min', [['min']]);
  // 最大化按钮里同时放「最大化」和「还原」两个图形，靠 body.is-maximized 切换显隐。
  paintWin('tb-max', [['max', 'ico-max'], ['restore', 'ico-restore']]);
  paintWin('tb-close', [['close']]);
}

/// 切皮肤时重画窗口按钮并换形态（标题栏属于外壳，不会跟着页面重渲染）。
function applyTitlebarSkin() {
  const mode = titlebarMode();
  document.documentElement.dataset.titlebar = mode;
  paintControls(mode);
}

/// 浏览器演示模式与移动端不注册自绘标题栏。
export function initTitlebar() {
  applyCustomTitlebar();
  if (IS_MOBILE) return;
  applyTitlebarSkin();
  // 切皮肤会改变按钮形态，需跟随主题事件重画。
  window.addEventListener('simple-live:theme', applyTitlebarSkin);
  if (!windowHandle()) {
    // 浏览器里没有窗口 API，默认隐藏标题栏；加 ?titlebar=1 可以只做视觉预览。
    if (!new URLSearchParams(location.search).has('titlebar')) {
      document.body.classList.add('no-titlebar');
    }
    return;
  }
  if (wired) return;
  wired = true;

  const bar = document.getElementById('titlebar');
  if (!bar) return;

  document.getElementById('tb-min')?.addEventListener('click', () => {
    appWindow.minimize().catch((error) => console.warn('最小化失败', error));
  });
  document.getElementById('tb-max')?.addEventListener('click', () => toggleMaximize());
  document.getElementById('tb-close')?.addEventListener('click', () => {
    // 关掉最后一个窗口就是退出进程（0.4.3 起不再有托盘常驻）。
    appWindow.close().catch((error) => console.warn('关闭失败', error));
  });

  // 拖动交给 data-tauri-drag-region，这里只补双击最大化。
  bar.addEventListener('dblclick', (event) => {
    if (event.target.closest('.titlebar-controls')) return;
    toggleMaximize();
  });

  bindResizeHandles();
  void syncMaximized();
  appWindow.onResized(() => void syncMaximized()).catch(() => {});
  document.addEventListener('fullscreenchange', () => {
    document.body.classList.toggle('is-fullscreen', Boolean(document.fullscreenElement));
  });
}

async function toggleMaximize() {
  const win = windowHandle();
  if (!win) return;
  try {
    await win.toggleMaximize();
  } catch (error) {
    console.warn('最大化切换失败', error);
  }
  // 状态回调有延迟，先乐观同步一次，避免按钮图标闪。
  window.setTimeout(() => void syncMaximized(), 60);
}

async function syncMaximized() {
  const win = windowHandle();
  if (!win) return;
  try {
    const value = await win.isMaximized();
    if (value === maximized) return;
    maximized = value;
    document.body.classList.toggle('is-maximized', value);
    const button = document.getElementById('tb-max');
    if (button) {
      button.title = value ? '还原' : '最大化';
      button.setAttribute('aria-label', value ? '还原' : '最大化');
    }
  } catch {
    /* 窗口还没就绪时忽略 */
  }
}

function bindResizeHandles() {
  for (const handle of document.querySelectorAll('.resize-handle')) {
    handle.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || maximized) return;
      const win = windowHandle();
      if (!win || typeof win.startResizeDragging !== 'function') return;
      event.preventDefault();
      event.stopPropagation();
      const direction = handle.dataset.direction;
      if (!direction) return;
      win.startResizeDragging(direction).catch(() => {});
    });
  }
}
