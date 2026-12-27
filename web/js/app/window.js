// 窗口位置与尺寸的记忆、屏幕方向；桌面端专用，移动端由系统全屏管理。
import { api } from '../data/api/index.js';
import { state } from '../data/store/index.js';
import { debounce } from '../core/debounce.js';
import { IS_MOBILE } from '../core/platform.js';

const WINDOW_STATE_KEY = 'starveil.window.v1';
let windowRestoring = false;

// 窗口尺寸下限，须与 tauri.conf.json 的 minWidth / minHeight 一致。
// 宽度放到 480 是为了让桌面窗口能拖进竖屏布局（见 core/layout.js 的 PORTRAIT_MAX_WIDTH）。
const MIN_WINDOW_WIDTH = 480;
const MIN_WINDOW_HEIGHT = 640;

function isUsableWindowSize(width, height) {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width >= MIN_WINDOW_WIDTH &&
    height >= MIN_WINDOW_HEIGHT
  );
}

async function restoreWindowState() {
  if (!state.settings.other?.rememberWindow) return;
  const tauri = window.__TAURI__?.window;
  if (!tauri?.getCurrentWindow) return;
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(WINDOW_STATE_KEY) || 'null');
  } catch {
    saved = null;
  }
  if (!saved || !Number.isFinite(saved.width) || !Number.isFinite(saved.height)) return;
  const win = tauri.getCurrentWindow();
  windowRestoring = true;
  try {
    if (saved.maximized) {
      await win.maximize();
      return;
    }
    // 存下来的是退化尺寸（窗口被拖到最小）时，用配置里的默认尺寸兜底。
    const width = Math.max(MIN_WINDOW_WIDTH, Math.round(saved.width));
    const height = Math.max(MIN_WINDOW_HEIGHT, Math.round(saved.height));
    await win.setSize(new tauri.PhysicalSize(width, height));
    if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      let visible = true;
      try {
        const monitors = await tauri.availableMonitors();
        visible = monitors.some(
          (monitor) =>
            saved.x < monitor.position.x + monitor.size.width &&
            saved.x + width > monitor.position.x &&
            saved.y < monitor.position.y + monitor.size.height &&
            saved.y + height > monitor.position.y
        );
      } catch {
        visible = true;
      }
      if (visible) await win.setPosition(new tauri.PhysicalPosition(saved.x, saved.y));
    }
  } catch (error) {
    console.warn('恢复窗口尺寸失败', error);
  } finally {
    setTimeout(() => {
      windowRestoring = false;
    }, 500);
  }
}

async function saveWindowState() {
  if (windowRestoring || !state.settings.other?.rememberWindow) return;
  const tauri = window.__TAURI__?.window;
  if (!tauri?.getCurrentWindow) return;
  try {
    const win = tauri.getCurrentWindow();
    const [position, size, maximized] = await Promise.all([
      win.outerPosition(),
      win.innerSize(),
      win.isMaximized(),
    ]);
    // 退化尺寸直接丢弃，别覆盖掉之前存好的正常值。
    if (!maximized && !isUsableWindowSize(size.width, size.height)) return;
    localStorage.setItem(
      WINDOW_STATE_KEY,
      JSON.stringify({
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized,
      })
    );
  } catch (error) {
    console.warn('保存窗口尺寸失败', error);
  }
}

/// 拖动与缩放会连续触发，停手 400ms 才落盘一次。
const saveWindowStateDebounced = debounce(saveWindowState, 400);

/// 应用屏幕方向（auto / portrait / landscape）；桌面端为空实现。
export function applyScreenOrientation() {
  const mode = state.settings.appearance?.orientation || 'auto';
  api.setScreenOrientation(mode).catch((error) => console.warn('设置屏幕方向失败', error));
}

export async function setupWindowState() {
  // 移动端窗口由系统全屏管理，记住尺寸没有意义（也没法恢复）。
  if (IS_MOBILE) return;
  const tauri = window.__TAURI__?.window;
  if (!tauri?.getCurrentWindow) return;
  await restoreWindowState();
  try {
    const win = tauri.getCurrentWindow();
    await win.onResized(saveWindowStateDebounced);
    await win.onMoved(saveWindowStateDebounced);
  } catch (error) {
    console.warn('注册窗口尺寸监听失败', error);
  }
}
