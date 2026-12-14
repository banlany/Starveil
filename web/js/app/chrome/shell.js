// 外壳：导航栏图标、主题按钮、顶栏刷新与搜索、平台锁定提示。

import { setRoomSystemBar, state, skinLockedMode, toggleTheme } from '../../data/store/index.js';
import { IS_MOBILE } from '../../core/platform.js';
import { scrollBehavior } from '../../core/motion.js';
import { PLATFORM_META, icon } from '../../ui/icons.js';
import { openModal, showToast } from '../../ui/components/index.js';
import { PAGES } from '../entries.js';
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
  // 移动端不留快捷主题按钮：底栏/侧栏只放导航，主题在设置里改。
  if (IS_MOBILE) {
    rail.querySelector('.rail-bottom')?.remove();
  } else {
    const themeButton = rail.querySelector('[data-action="theme"]');
    themeButton.innerHTML = icon(themeIcon(displayThemeMode()), 20);
    themeButton.addEventListener('click', () => {
      // 皮肤只有一套配色时禁用明暗切换，并给出说明。
      const locked = skinLockedMode();
      if (locked) {
        showToast(`当前皮肤只提供${locked === 'light' ? '浅色' : '深色'}主题`);
        return;
      }
      const mode = toggleTheme();
      themeButton.innerHTML = icon(themeIcon(mode), 20);
      showToast(mode === 'light' ? '已切换到浅色模式' : mode === 'system' ? '已跟随系统主题' : '已切换到深色模式');
    });
  }
  refreshThemeButton();
}

/// 主题按钮图标：浅色太阳、深色月亮、跟随系统半亮半暗。
function themeIcon(mode) {
  if (mode === 'light') return 'sun';
  if (mode === 'system') return 'contrast';
  return 'moon';
}

/// 按钮按实际生效的明暗档显示：皮肤只有一档时显示那一档。
function displayThemeMode() {
  return skinLockedMode() || state.settings.appearance?.theme || 'dark';
}

export function refreshThemeButton() {
  const button = rail.querySelector('[data-action="theme"]');
  if (!button) return;
  const mode = displayThemeMode();
  const locked = skinLockedMode();
  button.innerHTML = icon(themeIcon(mode), 20);
  if (locked) {
    button.title = `当前皮肤只提供${locked === 'light' ? '浅色' : '深色'}主题`;
    return;
  }
  button.title = mode === 'light' ? '当前浅色，点击跟随系统' : mode === 'system' ? '当前跟随系统，点击深色' : '当前深色，点击浅色';
}

/// 切平台/进未接入平台时的提示框。
export function showPlatformLocked(platform) {
  openModal({
    title: `${PLATFORM_META[platform]?.name || platform} 接口接入中`,
    subtitle: '当前版本先完成三站核心体验',
    body: `<p class="modal-text">这一版先接入哔哩哔哩、斗鱼、虎牙的推荐、分类、搜索、取流与弹幕；抖音和快手的接口（签名、protobuf 弹幕、播放地址）还在移植中。</p><p class="modal-text" style="margin-top:10px">界面已经预留平台入口，接入后不需要再改导航结构。</p>`,
    actions: [{ label: '知道了', kind: 'primary' }],
  });
}
