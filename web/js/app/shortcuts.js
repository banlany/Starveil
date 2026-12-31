// 全局快捷键与安卓返回键。返回动作与路由由 router 注入。
import { api } from '../data/api/index.js';
import { applyTheme, state } from '../data/store/index.js';
import { IS_MOBILE } from '../core/platform.js';

/// 安卓返回键：关浮层 → 退全屏 → 交给统一的 back() → 回首页 → 结束应用。
function androidBack({ back, canGoBack, go }) {
  const menu = document.querySelector('.menu-overlay:not(.closing)');
  if (menu) {
    // 菜单的「点外面关闭」是监听在 document 上的 pointerdown，这里补一个同样的事件。
    menu.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    return;
  }
  const modal = document.querySelector('.modal-overlay');
  if (modal) {
    modal.querySelector('.modal-close')?.click();
    return;
  }
  // 全屏时先退全屏；两处标记都要判断。
  if (
    document.documentElement.classList.contains('is-theater') ||
    document.querySelector('.room-page.is-theater')
  ) {
    window.dispatchEvent(new CustomEvent('starveil:exit-theater'));
    return;
  }
  if (canGoBack()) {
    back();
    return;
  }
  if (state.page !== 'home') {
    go('home', {}, { replace: true });
    return;
  }
  // 退无可退：结束应用（安卓走 finishAffinity，任务栈不会留空壳）。
  api.exitApp().catch(() => {});
}

export function initShortcuts({ go, back, canGoBack }) {
  document.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    if (event.ctrlKey && event.key.toLowerCase() === 'f' && state.page !== 'room') {
      event.preventDefault();
      go('search', {});
    }
    if (event.altKey && event.key === 'ArrowLeft' && state.page !== 'room') {
      event.preventDefault();
      back();
    }
    // 直播间有自己的 Esc（退全屏 / 退出直播间），不在这里重复处理。
    if (event.key === 'Escape' && state.page !== 'room' && canGoBack()) {
      // 有浮层开着时 Escape 只关浮层。
      if (document.querySelector('.modal-overlay, .menu-overlay:not(.closing)')) return;
      event.preventDefault();
      back();
    }
  });
  // 安卓物理返回键：由 MainActivity.onBackPressed 通过 evaluateJavascript 调用。
  if (IS_MOBILE) {
    window.__starveilBack = () => {
      try {
        androidBack({ back, canGoBack, go });
      } catch (error) {
        console.warn('返回键处理失败', error);
      }
    };
  }
  window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', () => {
    if (state.settings.appearance?.theme === 'system') applyTheme();
  });
}
