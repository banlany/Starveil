// 整页横滑层与槽位：相邻页计算、能否切页、移动端手势与落位。

import { ALL_PLATFORMS, isPlatformEnabled } from '../../data/api/index.js';
import { state } from '../../data/store/index.js';
import { currentMotion } from '../../core/motion.js';
import { IS_MOBILE } from '../../core/platform.js';
import { FAVORITES_SLOT, createPageSlider } from '../../ui/page-slide.js';
import { bindHorizontalSwipe } from '../../ui/swipe.js';
import { peekPage } from '../pager.js';
import { cacheKeyOf } from '../entries.js';

const view = document.getElementById('view');

// 落位与标签条进度由入口注入：横滑层不反向 import 入口，避免循环依赖。
let applySlot = () => {};
let slideProgress = () => {};
let slideFinish = () => {};

/// 整页横滑层：移动端跟手拖动，两端都能由平台标签点击驱动。
let slider = null;

/// 收干净横滑层：手势被打断时它可能还挂着半屏位移。
export function resetSlide() {
  slider?.reset();
}

// ------------------------------------------------------------ 槽位

/// 当前停在标签条的哪个槽位：分类页的书签独立于平台。
export function activeSlot() {
  return state.page === 'category' && state.categoryView === 'favorites' ? FAVORITES_SLOT : state.platform;
}

/// 标签条上的槽位顺序：分类页的书签固定在最左边。
function slotOrder() {
  const platforms = ALL_PLATFORMS.filter((item) => isPlatformEnabled(item));
  return state.page === 'category' ? [FAVORITES_SLOT, ...platforms] : platforms;
}

/// 相邻槽位：按槽位顺序取前一个/后一个，到两端返回空串。
function neighbourSlot(direction) {
  const order = slotOrder();
  const index = order.indexOf(activeSlot());
  if (index < 0) return '';
  return order[index + (direction === 'left' ? 1 : -1)] || '';
}

/// 目标槽位在当前槽位的哪一侧：目标在后就是左滑（页面向左退出），在前就右滑。
export function slotDirection(slot) {
  const order = slotOrder();
  const from = order.indexOf(activeSlot());
  const to = order.indexOf(slot);
  if (from < 0 || to < 0 || from === to) return '';
  return to > from ? 'left' : 'right';
}

/// 目标槽位留在缓存里的页面，滑动时直接拿它当预览，切过去不会又变回骨架。
export function cachedPageOf(route, slot) {
  const key = cacheKeyOf(route, {
    platform: slot,
    categoryView: slot === FAVORITES_SLOT ? 'favorites' : 'platform',
    params: {},
  });
  const entry = peekPage(key);
  return entry ? { node: entry.node, scroll: entry.scroll || 0 } : null;
}

/// 整页滑动切平台的前提：有滑动层、动效没关、停在可切页的列表页、没有浮层。
export function canSlidePlatform() {
  if (!slider || slider.isBusy() || currentMotion() === 'off') return false;
  if (state.page !== 'home' && state.page !== 'category') return false;
  return !document.querySelector('.modal-overlay, .menu-overlay:not(.closing)');
}

/// 点击平台标签：由横滑层从当前页一次滑到目标槽位；滑动层没收起时返回 false。
export function glideToSlot(route, slot, direction, onCommit, cached) {
  return Boolean(slider?.glide(route, slot, direction, onCommit, cached));
}

/// 整页横滑：跟手拖动当前页，同时把相邻槽位的骨架页从侧边推出来。
/// 抬起后按位移/速度决定是接上还是弹回。手势只在移动端绑定，
/// 点击平台标签在桌面与移动端都走同一层滑动。
export function initPageSlider({ onApplySlot, onProgress, onFinish } = {}) {
  if (typeof onApplySlot === 'function') applySlot = onApplySlot;
  if (typeof onProgress === 'function') slideProgress = onProgress;
  if (typeof onFinish === 'function') slideFinish = onFinish;
  slider = createPageSlider(view, {
    onProgress: (progress, ms, slot) => slideProgress(progress, ms, slot),
    onFinish: () => slideFinish(),
  });
  if (!IS_MOBILE) return;
  bindHorizontalSwipe(view, {
    canStart: () => {
      // 点击滑动正在跑时，别再插一手拖动。
      if (slider.isBusy()) return false;
      if (state.page !== 'home' && state.page !== 'category') return false;
      // 有浮层时手势归浮层，别在下面偷偷切页。
      return !document.querySelector('.modal-overlay, .menu-overlay:not(.closing)');
    },
    onStart: (direction) => {
      const slot = neighbourSlot(direction);
      if (!slot) return false;
      return slider.begin(state.page, slot, direction, cachedPageOf(state.page, slot));
    },
    onMove: (dx) => slider.move(dx),
    onEnd: (_, commit, velocity) => slider.settle(commit, (slot) => applySlot(slot), undefined, velocity),
    onCancel: () => slider.settle(false),
  });
}
