// 外壳：导航栏图标、顶栏刷新与搜索。

import { setRoomSystemBar, state } from '../../data/store/index.js';
import { scrollBehavior } from '../../core/motion.js';
import { icon } from '../../ui/icons.js';
import { setNoticeBarVisible } from '../../ui/components/index.js';
import { PAGES, levelOf } from '../entries.js';
import { currentHomeRefresh } from '../handlers.js';
import { syncPlatformTabs } from './tabs.js';

const view = document.getElementById('view');
const rail = document.getElementById('rail');
const topbar = document.getElementById('topbar');
const favoritesButton = document.getElementById('topbar-favorites');
const searchButton = document.getElementById('topbar-search');
const refreshButton = document.getElementById('topbar-refresh');

// 导航与书签动作由入口注入：外壳不反向 import 入口，避免循环依赖。
let goRoute = () => {};
let chooseFavorites = () => {};

/// 装配导航栏：接上导航动作后绑定一次事件。
export function initShell({ go, onFavorites } = {}) {
  if (typeof go === 'function') goRoute = go;
  if (typeof onFavorites === 'function') chooseFavorites = onFavorites;
  initRail();
}

export function setHomeRefreshing(loading) {
  refreshButton?.classList.toggle('is-loading', Boolean(loading));
}

export function renderChrome() {
  const config = PAGES[state.page] || PAGES.home;
  const keepRail = typeof config.rail === 'function' ? config.rail(state.routeParams) : config.rail;
  rail.classList.toggle('is-hidden', !keepRail);
  topbar.classList.toggle('is-hidden', !config.topbar);
  searchButton.classList.toggle('is-hidden', !config.search);
  // 刷新按钮钉在顶栏左上角（和关注页同一个位置），只在首页出现。
  if (refreshButton) refreshButton.hidden = state.page !== 'home';
  topbar.classList.toggle('has-refresh', state.page === 'home');
  view.className = `view ${config.className || ''}`.trim();
  // 直播间顶部是黑色画面，状态栏那条跟着换深色底（安卓）。
  const room = config.className === 'is-room';
  document.documentElement.classList.toggle('is-room', room);
  setRoomSystemBar(room);
  // 分类房间与搜索属于首页这一支，导航高亮停在首页。
  const activeRail = state.page === 'categoryRooms' || state.page === 'search' ? 'home' : state.page;
  for (const button of rail.querySelectorAll('.rail-btn[data-nav]')) {
    button.classList.toggle('active', button.dataset.nav === activeRail);
  }
  // 通知条只在带导航的一级页面显示；二级页与直播间有自己的标题栏与画面。
  setNoticeBarVisible(levelOf(state.page, state.routeParams) === 1);
  syncPlatformTabs();
}

/// 导航图标：线框与实心两版同时写入 DOM，由 CSS 按 .active 切换。
function initRail() {
  searchButton.innerHTML = icon('search', 20);
  if (refreshButton) {
    refreshButton.innerHTML = icon('refresh', 19);
    refreshButton.addEventListener('click', () => currentHomeRefresh()?.());
  }
  if (favoritesButton) favoritesButton.addEventListener('click', () => chooseFavorites());
  searchButton.addEventListener('click', () => goRoute('search', {}));
  const icons = {
    home: ['home', 'homeFilled'],
    follow: ['follow', 'followFilled'],
    category: ['category', 'categoryFilled'],
    settings: ['account', 'accountFilled'],
  };
  for (const button of rail.querySelectorAll('.rail-btn[data-nav]')) {
    const [line, fill] = icons[button.dataset.nav] || ['info', 'info'];
    button.innerHTML =
      `<span class="rail-ico rail-ico-line">${icon(line, 25)}</span>` +
      `<span class="rail-ico rail-ico-fill">${icon(fill, 25)}</span>`;
    button.addEventListener('click', () => {
      const route = button.dataset.nav;
      if (state.page === route) {
        // 分类页停在某个平台时，点导航回到书签。
        if (route === 'category' && state.categoryView !== 'favorites') {
          chooseFavorites();
          return;
        }
        view.scrollTo({ top: 0, behavior: scrollBehavior() });
        return;
      }
      // 一级导航作为新起点：go 会清空返回栈与层级地址。
      goRoute(route);
    });
  }
}
