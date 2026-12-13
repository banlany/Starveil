// 外壳：左侧导航、顶栏平台标签与下划线、整页横滑、主题按钮与平台锁定提示。
// 导航动作（render / go）由 router 在启动时注入，本模块不反向引用。
import { ALL_PLATFORMS, ENABLED_PLATFORMS, isPlatformEnabled } from '../data/api/index.js';
import { resetSearchState, skinLockedMode, state, toggleTheme } from '../data/store/index.js';
import { IS_MOBILE } from '../core/platform.js';
import { currentMotion, scrollBehavior } from '../core/motion.js';
import { PLATFORM_META, icon } from '../ui/icons.js';
import { escapeHtml, openModal, showToast } from '../ui/components/index.js';
import { createNavUnderline } from '../ui/controls/index.js';
import { FAVORITES_SLOT, createPageSlider } from '../ui/page-slide.js';
import { bindHorizontalSwipe } from '../ui/swipe.js';
import { peekPage } from './pager.js';
import { PAGES, cacheKeyOf } from './entries.js';
import { homeRefreshHandler } from './handlers.js';

const view = document.getElementById('view');
const rail = document.getElementById('rail');
const topbar = document.getElementById('topbar');
const platformTabs = document.getElementById('platform-tabs');
const favoritesButton = document.getElementById('topbar-favorites');
const searchButton = document.getElementById('topbar-search');
const refreshButton = document.getElementById('topbar-refresh');

// 导航动作由 router 注入。
let renderPage = () => {};
let goRoute = () => {};

export function bindNavigation({ render, go }) {
  renderPage = render;
  goRoute = go;
}

/// 整页横滑层：移动端跟手拖动，两端都能由平台标签点击驱动。
let slider = null;

/// 收干净横滑层：手势被打断时它可能还挂着半屏位移。
export function resetSlide() {
  slider?.reset();
}

export function setHomeRefreshing(loading) {
  refreshButton?.classList.toggle('is-loading', Boolean(loading));
}

// ------------------------------------------------------------ 槽位

/// 当前停在标签条的哪个槽位：分类页的书签独立于平台。
function activeSlot() {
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
function slotDirection(slot) {
  const order = slotOrder();
  const from = order.indexOf(activeSlot());
  const to = order.indexOf(slot);
  if (from < 0 || to < 0 || from === to) return '';
  return to > from ? 'left' : 'right';
}

/// 目标槽位留在缓存里的页面，滑动时直接拿它当预览，切过去不会又变回骨架。
function cachedPageOf(route, slot) {
  const key = cacheKeyOf(route, {
    platform: slot,
    categoryView: slot === FAVORITES_SLOT ? 'favorites' : 'platform',
    params: {},
  });
  const entry = peekPage(key);
  return entry ? { node: entry.node, scroll: entry.scroll || 0 } : null;
}

/// 整页滑动切平台的前提：有滑动层、动效没关、停在可切页的列表页、没有浮层。
function canSlidePlatform() {
  if (!slider || slider.isBusy() || currentMotion() === 'off') return false;
  if (state.page !== 'home' && state.page !== 'category') return false;
  return !document.querySelector('.modal-overlay, .menu-overlay:not(.closing)');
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
    if (direction && slider.glide(state.page, platform, direction, (target) => applyPlatform(target), cached)) {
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

// ------------------------------------------------------------ 标签条

/// 顶栏下划线：书签固定在左侧，色条挂在顶栏上，两者之间可以滑动。
const navUnderline = createNavUnderline(topbar);

/// 标签条的滚动位置：让目标标签尽量居中，两端夹住。
function tabScrollFor(tab) {
  const max = Math.max(0, platformTabs.scrollWidth - platformTabs.clientWidth);
  const center = tab.offsetLeft + tab.offsetWidth / 2 - platformTabs.clientWidth / 2;
  return Math.max(0, Math.min(center, max));
}

/// 槽位对应的标签元素：书签是顶栏左侧固定的按钮，其余是平台标签。
function slotElement(slot) {
  return slot === FAVORITES_SLOT ? favoritesButton : platformTabElement(slot);
}

function platformTabElement(platform) {
  return platformTabs.querySelector(`.nav-tab[data-platform="${platform}"]`);
}

/// 滑动中让标签条跟上页面进度：色条在两标签之间插值，文字颜色按进度混合，
/// 窄屏溢出时把目标标签一并滚进视野。ms 为 0 时跟手不补过渡，与页面位移同步。
let tabScrollFrom = 0;
function syncTabProgress(progress, ms, slot) {
  const from = slotElement(activeSlot());
  const to = slotElement(slot);
  if (!from || !to) return;
  if (!ms && progress === 0) tabScrollFrom = platformTabs.scrollLeft;
  navUnderline.slide(progress, from, to, ms);
  if (progress === 0 && ms) {
    // 没滑过去：标签条滚回起步位置。
    platformTabs.scrollTo({ left: tabScrollFrom, behavior: scrollBehavior() });
  } else {
    platformTabs.scrollLeft = tabScrollFrom + (tabScrollFor(to) - tabScrollFrom) * progress;
  }
  const leaving = Math.round((1 - progress) * 100);
  from.style.color = leaving === 100 ? '' : `color-mix(in srgb, var(--accent) ${leaving}%, var(--muted))`;
  to.style.color = `color-mix(in srgb, var(--accent) ${Math.round(progress * 100)}%, var(--muted))`;
}

/// 滑动层收起：交还过渡与文字颜色，位置留给 syncPlatformTabs 重设。
function endTabSlide() {
  navUnderline.release();
  for (const tab of platformTabs.querySelectorAll('.nav-tab')) tab.style.color = '';
  if (favoritesButton) favoritesButton.style.color = '';
}

/// 顶栏分隔线的位置：标签条在顶栏两侧的留白写进 `--tabs-inset`，两侧的线各自再让出 8px。
function syncTabsInset() {
  const box = platformTabs.getBoundingClientRect();
  const bar = topbar.getBoundingClientRect();
  if (!box.width || !bar.width) return;
  topbar.style.setProperty('--tabs-inset', `${Math.round(box.left - bar.left)}px`);
  topbar.classList.add('has-tabs-inset');
}

export function syncPlatformTabs() {
  syncTabsInset();
  // 分类页停在书签时平台标签都不选中，色条落在书签下面。
  const favoritesMode = state.page === 'category' && state.categoryView === 'favorites';
  let active = null;
  for (const tab of platformTabs.querySelectorAll('.nav-tab')) {
    const current = !favoritesMode && tab.dataset.platform === state.platform;
    tab.classList.toggle('active', current);
    tab.setAttribute('aria-selected', String(current));
    if (current) active = tab;
  }
  // 切页后把当前标签滚入视野（移动端标签条可横向滚动）。
  if (IS_MOBILE) active?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: scrollBehavior() });
  syncFavoritesTab(favoritesMode);
  navUnderline.place(active || (favoritesMode ? favoritesButton : null));
}

/// 分类页顶栏左侧固定的书签页，不参与平台标签的横向滚动。
function syncFavoritesTab(active) {
  const show = state.page === 'category';
  topbar.classList.toggle('has-favorites', show);
  if (!favoritesButton) return;
  favoritesButton.hidden = !show;
  // 隐藏时也要清掉选中态：下划线按 `.nav-tab.active` 找页签，留着的书签会抢走定位。
  const on = show && Boolean(active);
  favoritesButton.classList.toggle('active', on);
  favoritesButton.setAttribute('aria-selected', String(on));
}

function renderPlatformTabs() {
  platformTabs.innerHTML = ALL_PLATFORMS.map((platform) => {
    const envEnabled = ENABLED_PLATFORMS.includes(platform);
    const active = platform === state.platform;
    const meta = PLATFORM_META[platform];
    const label = meta.tab || meta.name;
    // 平台标签只放文字。
    return `<button class="nav-tab${active ? ' active' : ''}${envEnabled ? '' : ' is-disabled'}" data-platform="${platform}" role="tab" aria-selected="${active}" title="${escapeHtml(meta.name)}${envEnabled ? '' : '（即将支持）'}"><span>${escapeHtml(label)}</span></button>`;
  }).join('');
  for (const tab of platformTabs.querySelectorAll('.nav-tab')) {
    tab.addEventListener('click', () => selectCategoryPlatform(tab.dataset.platform));
  }
}

/// 整页横滑：跟手拖动当前页，同时把相邻槽位的骨架页从侧边推出来。
/// 抬起后按位移/速度决定是接上还是弹回。手势只在移动端绑定，
/// 点击平台标签在桌面与移动端都走同一层滑动。
function initPageSlider() {
  slider = createPageSlider(view, { onProgress: syncTabProgress, onFinish: endTabSlide });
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
    onEnd: (_, commit) => slider.settle(commit, (slot) => applySlot(slot)),
    onCancel: () => slider.settle(false),
  });
}

// ------------------------------------------------------------ 外壳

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
    refreshButton.addEventListener('click', () => homeRefreshHandler()?.());
  }
  if (favoritesButton) favoritesButton.addEventListener('click', () => selectCategoryFavorites());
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
          selectCategoryFavorites();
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

function refreshThemeButton() {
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

/// 启动外壳：内部事件只绑定一次。
export function initChrome() {
  renderPlatformTabs();
  initRail();
  initPageSlider();
  window.addEventListener('simple-live:theme', refreshThemeButton);
}

/// 主题按钮跟随设置变化重画（设置页改主题时用）。
export { refreshThemeButton };
