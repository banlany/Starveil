// 外壳装配入口：注入导航、编排切平台与槽位、把兄弟模块接到一起。

import { isPlatformEnabled } from '../../data/api/index.js';
import { resetSearchState, state } from '../../data/store/index.js';
import { FAVORITES_SLOT } from '../../ui/page-slide.js';
import { initShell, refreshThemeButton, renderChrome, setHomeRefreshing, showPlatformLocked } from './shell.js';
import { endTabSlide, initTabs, syncPlatformTabs, syncTabProgress } from './tabs.js';
import { cachedPageOf, canSlidePlatform, glideToSlot, initPageSlider, resetSlide, slotDirection } from './slide.js';

// 对外仍是同一个外壳模块：公开动作在这里汇总，调用方不用关心拆分。
export { refreshThemeButton, renderChrome, resetSlide, setHomeRefreshing, showPlatformLocked, syncPlatformTabs };

// 导航动作由 router 注入。
let renderPage = () => {};
let goRoute = () => {};

export function bindNavigation({ render, go }) {
  renderPage = render;
  goRoute = go;
}

// ------------------------------------------------------------ 切平台

export function selectPlatform(platform, options = {}) {
  if (!isPlatformEnabled(platform)) {
    if (!options.silent) showPlatformLocked(platform);
    return false;
  }
  if (state.platform === platform) return true;
  if (options.slide && canSlidePlatform()) {
    const direction = slotDirection(platform);
    const cached = cachedPageOf(state.page, platform);
    if (direction && glideToSlot(state.page, platform, direction, (target) => applyPlatform(target), cached)) {
      return true;
    }
  }
  applyPlatform(platform);
  return true;
}

/// 真正落地切平台：刷新标签条，列表页从缓存接上或现渲染。
/// 只改本次运行的平台，默认平台由「主页设置 → 默认平台」决定。
function applyPlatform(platform) {
  state.platform = platform;
  resetSearchState();
  // 分类页切平台就离开书签，回到该平台的分区树。
  if (state.page === 'category') state.categoryView = 'platform';
  syncPlatformTabs();
  if (state.page === 'home' || state.page === 'category') {
    // 位移已由横滑层走完，这里不再叠入场动画。
    renderPage({ keepScroll: false, animate: false });
  }
}

/// 落地上滑到的槽位：书签与平台共用同一层滑动。
function applySlot(slot) {
  if (slot === FAVORITES_SLOT) {
    state.categoryView = 'favorites';
    syncPlatformTabs();
    renderPage({ keepScroll: false, animate: false });
    return;
  }
  applyPlatform(slot);
}

/// 切到分类页的书签列表；已在分类页时直接重画。
export function selectCategoryFavorites() {
  state.categoryView = 'favorites';
  if (state.page !== 'category') {
    goRoute('category', {}, { replace: true });
    return;
  }
  renderPage({ fresh: true, animate: false });
}

/// 从书签切回某个平台的分区树。分类页里点当前平台的标签时，
/// selectPlatform 会因为平台没变而直接返回，所以这里单独处理。
export function selectCategoryPlatform(platform) {
  if (!isPlatformEnabled(platform)) {
    showPlatformLocked(platform);
    return;
  }
  if (state.page === 'category' && state.categoryView === 'favorites') {
    // 书签不属于任何平台，点标签直接落到该平台的分区树，不走横滑。
    state.categoryView = 'platform';
    applyPlatform(platform);
    return;
  }
  selectPlatform(platform, { slide: true });
}

// ------------------------------------------------------------ 装配

/// 启动外壳：内部事件只绑定一次。
export function initChrome() {
  // 顺序与拆分前一致：标签条 → 导航栏 → 横滑层 → 主题监听。
  initTabs({ onPick: selectCategoryPlatform });
  initShell({ go: (route, params, options) => goRoute(route, params, options), onFavorites: selectCategoryFavorites });
  initPageSlider({ onApplySlot: applySlot, onProgress: syncTabProgress, onFinish: endTabSlide });
  window.addEventListener('simple-live:theme', refreshThemeButton);
}
