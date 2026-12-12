// 下拉刷新：仅在列表顶部生效，松手超过阈值触发当前页的刷新动作。
import { currentMotion } from '../core/motion.js';
import { pullRefreshHandler } from './handlers.js';

export function initPullRefresh(view) {
  const indicator = document.createElement('div');
  indicator.className = 'pull-refresh';
  indicator.innerHTML = '<span class="pull-arrow"></span>';
  document.body.appendChild(indicator);

  const THRESHOLD = 64;
  const MAX = 96;
  // 浮标本身只滑出一小段，手指继续下拉也只是图标变化，别压到列表卡片上。
  const TRAVEL = 16;
  let startX = 0;
  let startY = 0;
  let pulling = false;
  let distance = 0;

  const reset = () => {
    pulling = false;
    distance = 0;
    indicator.classList.remove('ready', 'loading');
    indicator.style.transform = '';
    indicator.style.opacity = '';
  };

  view.addEventListener('touchstart', (event) => {
    if (!pullRefreshHandler() || view.scrollTop > 0 || event.touches.length !== 1) return;
    startX = event.touches[0].clientX;
    startY = event.touches[0].clientY;
    pulling = true;
    distance = 0;
  }, { passive: true });

  view.addEventListener('touchmove', (event) => {
    if (!pulling) return;
    const touch = event.touches[0];
    const delta = touch.clientY - startY;
    // 横向为主的那一下是翻页（swipe.js），别在顶上冒一个下拉胶囊出来。
    if (Math.abs(touch.clientX - startX) > Math.abs(delta)) {
      reset();
      return;
    }
    if (delta <= 0) {
      reset();
      return;
    }
    // 0.5 的阻尼：拖一屏只走半屏，手感接近原生下拉。
    distance = Math.min(MAX, delta * 0.5);
    indicator.style.opacity = '1';
    if (currentMotion() !== 'off') indicator.style.transform = `translate(-50%, ${Math.min(distance, TRAVEL)}px)`;
    const ready = distance >= THRESHOLD;
    indicator.classList.toggle('ready', ready);
  }, { passive: true });

  view.addEventListener('touchend', async () => {
    if (!pulling) return;
    const trigger = distance >= THRESHOLD;
    pulling = false;
    if (!trigger) {
      reset();
      return;
    }
    indicator.classList.add('loading');
    indicator.classList.remove('ready');
    indicator.style.transform = 'translate(-50%, 8px)';
    try {
      await pullRefreshHandler()?.();
    } catch {
      /* 页面自己会把失败原因显示出来 */
    }
    reset();
  }, { passive: true });

  view.addEventListener('touchcancel', reset, { passive: true });
}
