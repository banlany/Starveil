// 应用入口：路由、左侧导航、平台切换、主题与首次启动免责声明。
import { ALL_PLATFORMS, api, ENABLED_PLATFORMS, isPlatformEnabled, listFonts } from './api.js';
import { icon, PLATFORM_META } from './icons.js';
import {
  ACCOUNT_PLATFORMS,
  applyTheme,
  categorySlot,
  homeSlot,
  isFollowing,
  loadFollow,
  loadLogin,
  loadSkinIcons,
  saveSettings,
  skinLockedMode,
  state,
  toggleFollow,
  toggleTheme,
} from './store.js';
import { dismissOverlays, escapeHtml, openModal, textSpanOf, toast } from './ui.js';
import { webdavUrl } from './pages/settings/shared.js';
import { renderHome } from './pages/home.js';
import { renderCategory } from './pages/category.js';
import { renderCategoryRooms } from './pages/category-rooms.js';
import { renderFollow } from './pages/follow.js';
import { renderSearch } from './pages/search.js';
import { renderSettings, settingsHasUp, settingsUp, useWideSettings } from './pages/settings.js';
import { renderRoom } from './pages/room.js';
import { importData } from './sync/bundle.js';
import { refreshFollowStatus } from './follow-refresh.js';
import { installLogForwarding } from './log.js';
import { initTitlebar } from './titlebar.js';
import { bindHorizontalSwipe } from './swipe.js';
import { clearSwipeState, createPageSlider, FAVORITES_SLOT } from './page-slide.js';
import { initTooltips } from './tooltip.js';
import { applyPlatformFlags, IS_MOBILE } from './platform.js';
import { addEnterClass, currentMotion, scrollBehavior } from './motion.js';
import { forgetCovers, resumeCovers, trimCovers } from './image-cache.js';
import {
  PAGE_OTHER,
  PAGE_PLAIN,
  PAGE_RESOURCE,
  dropPage,
  keepPage,
  peekPage,
  setPageDispose,
  startPageSweep,
  takePage,
} from './page-cache.js';

const view = document.getElementById('view');
const rail = document.getElementById('rail');
const topbar = document.getElementById('topbar');
const platformTabs = document.getElementById('platform-tabs');
const favoritesButton = document.getElementById('topbar-favorites');
const searchButton = document.getElementById('topbar-search');
const refreshButton = document.getElementById('topbar-refresh');

// 每个页面的返回策略（back）：
//   none —— 一级页面，界面不提供返回，返回键直接回首页；
//   stack —— 弹返回栈；
//   up —— 页面内部还有一层，由 hasUp / up 决定（设置页的分区退回列表）；
//   room —— 退出直播间。
// rail 为函数时按当前参数算，用于设置页：单栏开着分区时收起底栏。
// cache 为离开时的释放方式，见 page-cache.js。
const PAGES = {
  home: { render: renderHome, rail: true, topbar: true, search: true, className: '', back: 'none', cache: PAGE_RESOURCE },
  category: { render: renderCategory, rail: true, topbar: true, search: false, className: '', back: 'none', cache: PAGE_RESOURCE },
  follow: { render: renderFollow, rail: true, topbar: false, search: false, className: '', back: 'none', cache: PAGE_PLAIN },
  settings: {
    render: renderSettings,
    rail: (params) => !params.section || useWideSettings(),
    topbar: false,
    search: false,
    className: '',
    back: 'up',
    cache: PAGE_PLAIN,
    hasUp: settingsHasUp,
    up: (params) => settingsUp(ctx, params),
  },
  categoryRooms: { render: renderCategoryRooms, rail: false, topbar: false, search: false, className: '', back: 'stack', cache: PAGE_RESOURCE },
  search: { render: renderSearch, rail: false, topbar: false, search: false, className: '', back: 'stack', cache: PAGE_RESOURCE },
  room: { render: renderRoom, rail: false, topbar: false, search: false, className: 'is-room', back: 'room', cache: PAGE_OTHER },
};

const backStack = [];
// 进房前所在的一级页面，即退出直播间后的返回目标。
let roomRoot = 'home';
let roomRootParams = {};
// 进入直播间时的返回栈深度；退出时恢复到该深度。
let roomStackDepth = 0;
let currentKey = '';
// 整页横滑层：移动端跟手拖动，两端都能由平台标签点击驱动。
let slider = null;
const scrollPositions = new Map();
const SCROLL_POSITION_LIMIT = 64;
let timerHandle = 0;
// 定时关闭的到点时刻，供「更多」菜单显示剩余时间。
let timerDeadline = 0;
// 首页把「刷新推荐」的动作注册到这里，顶栏那个按钮只负责触发。
let homeRefreshHandler = null;
// 信息流页面注册的下拉刷新动作（首页 / 关注 / 分类列表各自提供）。
let pullRefreshHandler = null;
// 关注页注册的刷新入口：启动刷新在页面已挂载时走它，按钮会转。
let followRefreshHandler = null;
// 缓存页回到前台时的回调。
let pageActivate = null;

const ctx = {
  go,
  back,
  exitRoom,
  refresh: () => render({ keepScroll: false, fresh: true }),
  route: () => state.page,
  params: () => state.routeParams,
  /// 只改当前路由的参数，不重画（页内切换用）。
  patchParams(patch) {
    state.routeParams = { ...state.routeParams, ...patch };
  },
  selectPlatform,
  selectCategoryFavorites,
  selectCategoryPlatform,
  openRoom,
  openCategoryRooms,
  isFollowing: (platform, roomId) => isFollowing(platform, roomId),
  followFromCard,
  restartTimer,
  sleepTimer: sleepTimerState,
  setSleepTimer,
  setHomeRefresh(handler) {
    homeRefreshHandler = typeof handler === 'function' ? handler : null;
  },
  setHomeRefreshing(loading) {
    refreshButton?.classList.toggle('is-loading', Boolean(loading));
  },
  /// 注册/清除当前页面的下拉刷新动作（页面 cleanup 时传 null）。
  setPullRefresh(handler) {
    pullRefreshHandler = typeof handler === 'function' ? handler : null;
  },
  /// 注册/清除关注页的刷新入口（页面 cleanup 时传 null）。
  setFollowRefresh(handler) {
    followRefreshHandler = typeof handler === 'function' ? handler : null;
  },
  /// 缓存页重新回到前台时的回调（数据过期检查这类事，不重画页面）。
  setPageActivate(handler) {
    pageActivate = typeof handler === 'function' ? handler : null;
  },
};

function routeKey(route, params) {
  return `${route}:${JSON.stringify(params || {})}`;
}

function go(route, params = {}, options = {}) {
  if (!PAGES[route]) return;
  const nextKey = routeKey(route, params);
  if (nextKey === routeKey(state.page, state.routeParams)) {
    if (!options.keepScroll) render({ keepScroll: options.keepScroll });
    return;
  }
  if (!options.replace && state.page) {
    backStack.push({ route: state.page, params: state.routeParams, key: currentKey });
    if (backStack.length > 40) backStack.shift();
  }
  // 从别的页面进分类时先落在书签；书签与平台分区树各自有缓存，互不影响。
  if (route === 'category' && state.page !== 'category') {
    state.categoryView = 'favorites';
  }
  state.page = route;
  state.routeParams = params;
  render({ keepScroll: options.keepScroll });
}

/// 当前页面是否还有上一层：决定界面是否画返回箭头、返回键是否生效。
function canGoBack() {
  const config = PAGES[state.page];
  if (config?.back === 'room') return true;
  if (config?.back === 'up' && config.hasUp?.(state.routeParams)) return true;
  return backStack.length > 0;
}

/// 全应用唯一的返回出口：返回箭头、Esc、Alt+←、安卓返回键都走这里。
function back() {
  const config = PAGES[state.page];
  if (config?.back === 'up' && config.hasUp?.(state.routeParams)) {
    config.up?.(state.routeParams);
    return;
  }
  const previous = backStack.pop();
  if (!previous) {
    // 栈已经空了：直播间里退出一级页面，其余情况回首页。
    if (state.page === 'room') {
      exitRoom();
      return;
    }
    state.page = 'home';
    state.routeParams = {};
    render({ dir: 'back' });
    return;
  }
  state.page = previous.route;
  state.routeParams = previous.params;
  render({ keepScroll: true, dir: 'back' });
}

function exitRoom() {
  // 返回：回到进入直播间前的一级页面，并保留更早的来路。
  if (roomStackDepth >= 0 && roomStackDepth < backStack.length) {
    backStack.length = roomStackDepth;
  }
  state.page = roomRoot && PAGES[roomRoot] ? roomRoot : 'home';
  state.routeParams = roomRoot && PAGES[roomRoot] ? roomRootParams : {};
  render({ keepScroll: true, dir: 'back' });
}

function openRoom(platform, roomId) {
  if (!isPlatformEnabled(platform)) {
    showPlatformLocked(platform);
    return;
  }
  // 只有从非直播间页面进来时才更新根页面；直播间之间跳转保持原来的根。
  if (state.page && state.page !== 'room') {
    roomRoot = state.page;
    roomRootParams = state.routeParams;
    roomStackDepth = backStack.length;
  }
  // 同平台进房（从搜索结果/首页点卡片）不要动缓存，否则返回后列表和关键词都没了。
  const platformChanged = platform !== state.platform;
  state.platform = platform;
  if (platformChanged) {
    // 切换平台时清掉上一平台的列表缓存。
    resetSearchState();
    syncPlatformTabs();
  }
  go('room', { platform, roomId: String(roomId) });
}

function openCategoryRooms(params) {
  go('categoryRooms', params);
}

function followFromCard(room) {
  const platform = room.platform || state.platform;
  const following = toggleFollow({ ...room, platform });
  toast(following ? '已加入关注' : '已取消关注', following ? 'success' : 'info');
  return following;
}

function showPlatformLocked(platform) {
  openModal({
    title: `${PLATFORM_META[platform]?.name || platform} 接口接入中`,
    subtitle: '当前版本先完成三站核心体验',
    body: `<p class="modal-text">这一版先接入哔哩哔哩、斗鱼、虎牙的推荐、分类、搜索、取流与弹幕；抖音和快手的接口（签名、protobuf 弹幕、播放地址）还在移植中。</p><p class="modal-text" style="margin-top:10px">界面已经预留平台入口，接入后不需要再改导航结构。</p>`,
    actions: [{ label: '知道了', kind: 'primary' }],
  });
}

/// 切平台只清搜索页的临时结果：首页与分类页各自按平台留着，切回来内容还在。
function resetSearchState() {
  state.search.results = [];
  state.search.keyword = '';
}

function selectPlatform(platform, options = {}) {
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

/// 整页滑动切平台的前提：有滑动层、动效没关、停在可切页的列表页、没有浮层。
function canSlidePlatform() {
  if (!slider || slider.isBusy() || currentMotion() === 'off') return false;
  if (state.page !== 'home' && state.page !== 'category') return false;
  return !document.querySelector('.modal-overlay, .menu-overlay:not(.closing)');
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
    render({ keepScroll: false, animate: false });
  }
}

/// 落地上滑到的槽位：书签与平台共用同一层滑动。
function applySlot(slot) {
  if (slot === FAVORITES_SLOT) {
    state.categoryView = 'favorites';
    syncPlatformTabs();
    render({ keepScroll: false, animate: false });
    return;
  }
  applyPlatform(slot);
}

/// 下划线与标签文字等长：取文字实际边界，没有文字时退回整个标签。
function tabUnderlineBox(tab) {
  const span = textSpanOf(tab);
  return {
    left: tab.offsetLeft + (span ? span.left : 0),
    width: span ? span.width : tab.offsetWidth,
  };
}

function platformTabElement(platform) {
  return platformTabs.querySelector(`.platform-tab[data-platform="${platform}"]`);
}

/// 把平台标签下方的主色条移到当前标签下。
let platformUnderlineReady = false;
function placePlatformUnderline(active) {
  const underline = platformTabs.querySelector('.tab-underline');
  if (!underline) return;
  // 停在书签时平台标签都不选中，色条收起。
  if (!active) {
    underline.style.width = '0px';
    return;
  }
  const box = tabUnderlineBox(active);
  if (!platformUnderlineReady) underline.style.transition = 'none';
  underline.style.width = `${Math.max(0, box.width)}px`;
  underline.style.transform = `translateX(${box.left}px)`;
  if (!platformUnderlineReady) {
    // 首帧直接定位，别让色条从最左边滑进第一个标签。
    void underline.offsetWidth;
    underline.style.transition = '';
    platformUnderlineReady = true;
  }
}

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

/// 滑动中让标签条跟上页面进度：色条在两标签之间插值，文字颜色按进度混合，
/// 窄屏溢出时把目标标签一并滚进视野。ms 为 0 时跟手不补过渡，与页面位移同步。
/// 书签与平台标签的下划线分属两个容器，跨到书签时只做文字渐变。
let tabScrollFrom = 0;
function syncTabProgress(progress, ms, slot) {
  const from = slotElement(activeSlot());
  const to = slotElement(slot);
  if (!from || !to) return;
  const underline = platformTabs.querySelector('.tab-underline');
  const acrossFavorites = from === favoritesButton || to === favoritesButton;
  if (underline && !acrossFavorites) {
    if (!ms && progress === 0) tabScrollFrom = platformTabs.scrollLeft;
    const fromBox = tabUnderlineBox(from);
    const toBox = tabUnderlineBox(to);
    const width = fromBox.width + (toBox.width - fromBox.width) * progress;
    const left = fromBox.left + (toBox.left - fromBox.left) * progress;
    underline.style.transition = ms ? `transform ${ms}ms var(--ease), width ${ms}ms var(--ease)` : 'none';
    underline.style.width = `${Math.max(0, width)}px`;
    underline.style.transform = `translateX(${left}px)`;
    if (progress === 0 && ms) {
      // 没滑过去：标签条滚回起步位置。
      platformTabs.scrollTo({ left: tabScrollFrom, behavior: scrollBehavior() });
    } else {
      platformTabs.scrollLeft = tabScrollFrom + (tabScrollFor(to) - tabScrollFrom) * progress;
    }
  }
  const leaving = Math.round((1 - progress) * 100);
  from.style.color = leaving === 100 ? '' : `color-mix(in srgb, var(--accent) ${leaving}%, var(--muted))`;
  to.style.color = `color-mix(in srgb, var(--accent) ${Math.round(progress * 100)}%, var(--muted))`;
}

/// 滑动层收起：交还过渡与文字颜色，位置留给 syncPlatformTabs 重设。
function endTabSlide() {
  const underline = platformTabs.querySelector('.tab-underline');
  if (underline) underline.style.transition = '';
  for (const tab of platformTabs.querySelectorAll('.platform-tab')) tab.style.color = '';
  if (favoritesButton) favoritesButton.style.color = '';
}

/// 重新测量并移动色条：ResizeObserver 观察标签条，resize/orientationchange 兜底，debounce 120ms。
function initUnderlineTracking() {
  let timer = 0;
  const sync = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      // 直播间里顶栏是 display:none，量出来全是 0，跳过这一轮。
      if (!platformTabs.offsetWidth) return;
      syncPlatformTabs();
    }, 120);
  };
  window.addEventListener('resize', sync);
  window.addEventListener('orientationchange', sync);
  if (typeof ResizeObserver === 'function') new ResizeObserver(sync).observe(platformTabs);
}

/// 顶栏分隔线的位置：标签条在顶栏两侧的留白写进 `--tabs-inset`，两侧的线各自再让出 8px。
function syncTabsInset() {
  const box = platformTabs.getBoundingClientRect();
  const bar = topbar.getBoundingClientRect();
  if (!box.width || !bar.width) return;
  topbar.style.setProperty('--tabs-inset', `${Math.round(box.left - bar.left)}px`);
  topbar.classList.add('has-tabs-inset');
}

function syncPlatformTabs() {
  syncTabsInset();
  // 分类页停在书签时平台标签都不选中，色条落在书签下面。
  const favoritesMode = state.page === 'category' && state.categoryView === 'favorites';
  let active = null;
  for (const tab of platformTabs.querySelectorAll('.platform-tab')) {
    const current = !favoritesMode && tab.dataset.platform === state.platform;
    tab.classList.toggle('active', current);
    tab.setAttribute('aria-selected', String(current));
    if (current) active = tab;
  }
  // 切页后把当前标签滚入视野（移动端标签条可横向滚动）。
  if (IS_MOBILE) active?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: scrollBehavior() });
  placePlatformUnderline(active);
  syncFavoritesTab(favoritesMode);
}

/// 分类页顶栏左侧固定的书签页，不参与平台标签的横向滚动。
function syncFavoritesTab(active) {
  const show = state.page === 'category';
  topbar.classList.toggle('has-favorites', show);
  if (!favoritesButton) return;
  favoritesButton.hidden = !show;
  if (!show) return;
  favoritesButton.classList.toggle('active', active);
  favoritesButton.setAttribute('aria-selected', String(active));
  const underline = favoritesButton.querySelector('.tab-underline');
  const span = textSpanOf(favoritesButton);
  if (!underline || !span) return;
  underline.style.width = `${span.width}px`;
  underline.style.transform = `translateX(${span.left}px)`;
}

/// 切到分类页的书签列表；已在分类页时直接重画。
function selectCategoryFavorites() {
  state.categoryView = 'favorites';
  if (state.page !== 'category') {
    go('category', {}, { replace: true });
    return;
  }
  render({ fresh: true, animate: false });
}

/// 从书签切回某个平台的分区树。分类页里点当前平台的标签时，
/// selectPlatform 会因为平台没变而直接返回，所以这里单独处理。
function selectCategoryPlatform(platform) {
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

function renderPlatformTabs() {
  platformTabs.innerHTML = ALL_PLATFORMS.map((platform) => {
    const envEnabled = ENABLED_PLATFORMS.includes(platform);
    const active = platform === state.platform;
    const meta = PLATFORM_META[platform];
    const label = meta.tab || meta.name;
    // 平台标签只放文字。
    return `<button class="platform-tab${active ? ' active' : ''}${envEnabled ? '' : ' is-disabled'}" data-platform="${platform}" role="tab" aria-selected="${active}" title="${escapeHtml(meta.name)}${envEnabled ? '' : '（即将支持）'}"><span>${escapeHtml(label)}</span></button>`;
  }).join('') + '<span class="tab-underline" aria-hidden="true"></span>';
  for (const tab of platformTabs.querySelectorAll('.platform-tab')) {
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

function renderChrome() {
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

// 页面的留与丢交给 page-cache.js 统一管理：资源页按内存等级计时释放，其余离开即销毁。
// 当前页：{ route, platform, categoryView, params, node, cleanup, scroll, ... }。
let currentPage = null;

/// 缓存键：路由 + 平台 + 视图 + 参数；不保留的页面返回空串。
function cacheKeyOf(route, { platform, categoryView, params } = {}) {
  if (PAGES[route]?.cache !== PAGE_RESOURCE) return '';
  // 分类页的书签与平台分区树是两份内容，各存一份；书签不属于任何平台。
  if (route === 'category') return categoryView === 'favorites' ? 'category|favorites' : `category|${platform}`;
  // 首页按平台各留一份。
  if (route === 'home') return `home|${platform}`;
  // 二级页与搜索按参数区分，参数里带着平台与分区。
  return `${route}|${paramKey(params)}`;
}

/// 参数的稳定文本：键排序后拼接，供缓存键使用。
function paramKey(params) {
  return Object.entries(params || {})
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}:${value}`)
    .join('\u0001');
}

/// 执行页面的清理钩子。keepHandlers 为真时把当前的刷新注册原样还回去：
/// 释放后台缓存不能把前台页面的顶栏按钮与下拉刷新一起清掉。
function runCleanup(fn, keepHandlers = false) {
  if (!fn) return;
  const saved = keepHandlers
    ? { home: homeRefreshHandler, pull: pullRefreshHandler, activate: pageActivate }
    : null;
  if (keepHandlers) {
    homeRefreshHandler = null;
    pullRefreshHandler = null;
    pageActivate = null;
  }
  try {
    fn();
  } catch (error) {
    console.error('cleanup', error);
  }
  if (saved) {
    homeRefreshHandler = saved.home;
    pullRefreshHandler = saved.pull;
    pageActivate = saved.activate;
  }
}

/// 把当前页从 view 上摘下来：资源页连同监听与刷新入口一起留在缓存里，其余销毁。
/// 返回留在缓存里的页面节点，交给调用方回收它的封面。
function stashPage() {
  const leaving = currentPage;
  currentPage = null;
  if (!leaving) return null;
  const cacheKey = cacheKeyOf(leaving.route, leaving);
  if (!cacheKey || !leaving.node) {
    forgetCovers(leaving.node);
    runCleanup(leaving.cleanup);
    return null;
  }
  leaving.scroll = view.scrollTop;
  // 从这一刻开始算保留时长：到期整页销毁，再进来重新加载。
  leaving.awayAt = Date.now();
  // 页面注册的刷新动作跟着页面走，切回时还给顶栏按钮与下拉手势。
  leaving.homeRefresh = homeRefreshHandler;
  leaving.pullRefresh = pullRefreshHandler;
  leaving.activate = pageActivate;
  homeRefreshHandler = null;
  pullRefreshHandler = null;
  pageActivate = null;
  keepPage(cacheKey, leaving);
  return leaving.node;
}

/// 释放一份缓存的页面：封面登记、监听与（到期的）数据槽一起清掉。
setPageDispose((entry, reason) => {
  forgetCovers(entry.node);
  runCleanup(entry.cleanup, true);
  if (reason === 'expired') resetPageData(entry);
});

/// 清掉该页的数据槽，下次渲染不再复用内存里的列表。
function resetPageData(entry) {
  if (entry.route === 'home') {
    Object.assign(homeSlot(entry.platform), {
      items: [],
      page: 0,
      loading: false,
      done: false,
      error: '',
      loadedAt: 0,
    });
  } else if (entry.route === 'category' && entry.categoryView !== 'favorites') {
    Object.assign(categorySlot(entry.platform), { tree: [], expanded: {}, loading: false, error: '' });
  } else if (entry.route === 'search') {
    // 搜索页的节点没了，结果也不再留着：再进来等同重启后的空页。
    resetSearchState();
    state.search.anchors = [];
  }
  // 分类书签与二级列表的数据跟着页面节点一起没了，不需要额外清。
}

startPageSweep();

/// 二级页的标准返回栏：返回箭头 + 标题 + 右侧操作。页面通过 render 返回 header 描述，
/// 由外壳插到页面最前面，返回动作统一走 back()。
function subpageHeader({ title, extra }) {
  const header = document.createElement('header');
  header.className = 'subpage-header';
  header.innerHTML = `<button class="icon-btn back-btn" title="返回">${icon('back', 20)}</button><h1></h1>`;
  header.querySelector('h1').textContent = title || '';
  if (extra?.length) {
    const box = document.createElement('div');
    box.className = 'header-extra';
    for (const node of extra) box.appendChild(node);
    header.appendChild(box);
  }
  header.querySelector('.back-btn').addEventListener('click', () => back());
  return header;
}

function render({ keepScroll = false, dir = 'forward', animate = true, fresh = false } = {}) {
  // 路由切换时关掉可能还没关的浮层，避免它跟着进入下一个页面。
  dismissOverlays();
  window.dispatchEvent(new CustomEvent('simple-live:route'));
  // 重画前把滑动层收干净：手势被打断时它可能还挂着半屏位移。
  slider?.reset();
  const leavingScroll = view.scrollTop;
  const leavingNode = stashPage();
  if (currentKey) {
    scrollPositions.delete(currentKey);
    scrollPositions.set(currentKey, leavingScroll);
    while (scrollPositions.size > SCROLL_POSITION_LIMIT) {
      scrollPositions.delete(scrollPositions.keys().next().value);
    }
  }
  currentKey = routeKey(state.page, state.routeParams);
  renderChrome();
  const cacheKey = cacheKeyOf(state.page, {
    platform: state.platform,
    categoryView: state.categoryView,
    params: state.routeParams,
  });
  if (fresh) dropPage(cacheKey);
  const cached = takePage(cacheKey);
  if (cached) {
    view.replaceChildren(cached.node);
    // 挂回文档会重播仍在队列里的入场动画、也可能带着上次被打断的位移，一并摘干净。
    clearSwipeState(cached.node);
    cached.node.classList.remove('page-enter', 'back');
    for (const card of cached.node.querySelectorAll('.card-enter')) card.classList.remove('card-enter');
    homeRefreshHandler = cached.homeRefresh || null;
    pullRefreshHandler = cached.pullRefresh || null;
    pageActivate = cached.activate || null;
    currentPage = cached;
    // 页面没离开过，退回原来的滚动位置。
    view.scrollTop = cached.scroll || 0;
    resumeCovers();
    // 回到前台的页面自己判断要不要补数据，不重画整页。
    pageActivate?.();
  } else {
    view.innerHTML = '';
    view.scrollTop = 0;
    const config = PAGES[state.page] || PAGES.home;
    let pageCleanup = null;
    let pageHeader = null;
    let pageFailed = false;
    try {
      // 页面返回清理函数，或 { cleanup, header }：header 交给外壳画。
      const result = config.render(ctx, state.routeParams);
      if (typeof result === 'function') pageCleanup = result;
      else if (result) {
        pageCleanup = result.cleanup || null;
        pageHeader = result.header || null;
      }
    } catch (error) {
      pageFailed = true;
      console.error(error);
      view.innerHTML = `<div class="page-error" style="margin:40px"><span>页面渲染失败：${escapeHtml(error)}</span><button class="btn small" id="render-retry">回到首页</button></div>`;
      view.querySelector('#render-retry')?.addEventListener('click', () => {
        backStack.length = 0;
        go('home', {}, { replace: true });
      });
    }
    currentPage = {
      route: state.page,
      platform: state.platform,
      categoryView: state.categoryView,
      params: state.routeParams,
      // 渲染失败的错误页不进缓存，下次进来重新试。
      node: pageFailed ? null : view.firstElementChild,
      cleanup: pageCleanup,
      scroll: 0,
    };
    if (pageHeader && currentPage.node) currentPage.node.prepend(subpageHeader(pageHeader));
    if (keepScroll) {
      const target = scrollPositions.get(currentKey) || 0;
      requestAnimationFrame(() => {
        view.scrollTop = target;
      });
    }
  }
  // 页面入场动画；直播间跳过，返回时从上方落下。切平台的位移由横滑层自己做。
  const pageEl = view.firstElementChild;
  if (animate && pageEl && state.page !== 'room') {
    addEnterClass(pageEl, 'page-enter');
    if (dir === 'back') addEnterClass(pageEl, 'back');
  } else if (pageEl) {
    // 从缓存取回的页面带着上次的入场 class，挂回文档会重播，这里摘掉。
    pageEl.classList.remove('page-enter', 'back');
  }
  // 新页挂好后再回收：此刻离开的页面已脱离文档，封面能按保留数释放。
  trimCovers(leavingNode);
}

function initRail() {
  searchButton.innerHTML = icon('search', 20);
  if (refreshButton) {
    refreshButton.innerHTML = icon('refresh', 19);
    refreshButton.addEventListener('click', () => homeRefreshHandler?.());
  }
  if (favoritesButton) favoritesButton.addEventListener('click', () => selectCategoryFavorites());
  // 导航图标两版（线框/实心）同时写入 DOM，由 CSS 按 .active 切换。
  // 第四项显示为「我的」，路由名仍为 settings。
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
      // 一级导航作为新起点，清空返回栈
      backStack.length = 0;
      go(route, {}, { replace: true });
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
        toast(`当前皮肤只提供${locked === 'light' ? '浅色' : '深色'}主题`);
        return;
      }
      const mode = toggleTheme();
      themeButton.innerHTML = icon(themeIcon(mode), 20);
      toast(mode === 'light' ? '已切换到浅色模式' : mode === 'system' ? '已跟随系统主题' : '已切换到深色模式');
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

function showDisclaimer() {
  if (state.settings.disclaimerAccepted) return;
  const body = document.createElement('div');
  body.innerHTML = `
    <p class="modal-text">欢迎使用 Starveil。本应用是一个聚合直播客户端，用于学习和研究桌面端开发。</p>
    <p class="modal-text" style="margin-top:10px">应用不提供、不存储、不转播任何直播内容；所有视频流、弹幕、封面与商标均归各直播平台及主播所有。请遵守所在地区法律法规和各平台服务条款。</p>
    <p class="modal-text" style="margin-top:10px">继续使用即表示你已阅读并同意上述说明。若你不希望自己的直播间被展示，请通过平台渠道处理。</p>`;
  openModal({
    title: '免责声明',
    subtitle: '首次使用前请阅读',
    width: 480,
    body,
    actions: [
      { label: '退出应用', kind: 'ghost', onClick: () => api.quitApp().catch(() => window.close()) },
      {
        label: '已阅读并同意',
        kind: 'primary',
        onClick: () => {
          state.settings.disclaimerAccepted = true;
          state.settings.firstRun = false;
          saveSettings();
          toast('欢迎使用 Starveil', 'success');
        },
      },
    ],
    onClose: () => {},
  });
}

function restartTimer() {
  clearTimeout(timerHandle);
  timerHandle = 0;
  const minutes = Math.max(1, Number(state.settings.timer.minutes) || 60);
  if (!state.settings.timer.enabled) {
    timerDeadline = 0;
    return;
  }
  timerDeadline = Date.now() + minutes * 60 * 1000;
  timerHandle = setTimeout(() => {
    const once = Boolean(state.settings.timer.once);
    if (once) {
      // 先落盘开关再退出，保证「只生效一次」。
      state.settings.timer.enabled = false;
      saveSettings();
    }
    timerDeadline = 0;
    toast(once ? '定时关闭已生效，正在退出（下次启动不会再自动计时）' : '定时关闭时间到，正在退出…');
    setTimeout(() => api.quitApp().catch(() => window.close()), 900);
  }, minutes * 60 * 1000);
}

/// 定时关闭的实时状态，设置页与「更多」菜单共用。
function sleepTimerState() {
  const minutes = Math.max(1, Number(state.settings.timer.minutes) || 60);
  const remaining = timerDeadline > 0 ? Math.max(0, timerDeadline - Date.now()) : 0;
  return { enabled: Boolean(state.settings.timer.enabled) && remaining > 0, minutes, remaining };
}

/// 设置/取消定时关闭（分钟，0 取消）。
function setSleepTimer(minutes) {
  const value = Math.round(Number(minutes) || 0);
  state.settings.timer.enabled = value > 0;
  if (value > 0) state.settings.timer.minutes = Math.max(1, Math.min(720, value));
  saveSettings();
  restartTimer();
  return sleepTimerState();
}

/// 安卓返回键：关浮层 → 退全屏 → 交给统一的 back() → 回首页 → 结束应用。
function handleAndroidBack() {
  const menu = document.querySelector('.menu-overlay:not(.closing)');
  if (menu) {
    // 菜单的「点外面关闭」是监听在 document 上的 mousedown，这里补一个同样的事件。
    menu.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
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
    window.dispatchEvent(new CustomEvent('simple-live:exit-theater'));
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

function initGlobalShortcuts() {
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
  searchButton.addEventListener('click', () => go('search', {}));
  // 安卓物理返回键：由 MainActivity.onBackPressed 通过 evaluateJavascript 调用。
  if (IS_MOBILE) {
    window.__starveilBack = () => {
      try {
        handleAndroidBack();
      } catch (error) {
        console.warn('返回键处理失败', error);
      }
    };
  }
  window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', () => {
    if (state.settings.appearance?.theme === 'system') applyTheme();
  });
}

/// 下拉刷新：仅在列表顶部生效，松手超过阈值触发当前页的刷新动作。
function initPullRefresh() {
  const indicator = document.createElement('div');
  indicator.className = 'pull-refresh';
  indicator.innerHTML = '<span class="pull-arrow"></span><span class="pull-text">下拉刷新</span>';
  document.body.appendChild(indicator);
  const label = indicator.querySelector('.pull-text');

  const THRESHOLD = 64;
  const MAX = 96;
  // 胶囊本身只滑出一小段，手指继续下拉也只是文案变化，别压到列表卡片上。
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
    label.textContent = '下拉刷新';
  };

  view.addEventListener('touchstart', (event) => {
    if (!pullRefreshHandler || view.scrollTop > 0 || event.touches.length !== 1) return;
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
    label.textContent = ready ? '松开刷新' : '下拉刷新';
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
    label.textContent = '正在刷新…';
    indicator.style.transform = 'translate(-50%, 8px)';
    try {
      await pullRefreshHandler?.();
    } catch {
      /* 页面自己会把失败原因显示出来 */
    }
    reset();
  }, { passive: true });

  view.addEventListener('touchcancel', reset, { passive: true });
}

/// 横竖屏切换时重排设置页：竖屏是列表与分区页，横屏是两栏。
function initOrientationLayout() {
  if (!IS_MOBILE) return;
  window.matchMedia?.('(orientation: landscape)').addEventListener?.('change', () => {
    if (state.page === 'settings') render({ keepScroll: false });
  });
}

const WINDOW_STATE_KEY = 'starveil.window.v1';
let windowRestoring = false;
let windowSaveTimer = 0;

// 窗口尺寸下限，须与 tauri.conf.json 的 minWidth / minHeight 一致。
const MIN_WINDOW_WIDTH = 1080;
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

function debounceWindowSave() {
  clearTimeout(windowSaveTimer);
  windowSaveTimer = setTimeout(saveWindowState, 400);
}

/// 应用屏幕方向（auto / portrait / landscape）；桌面端为空实现。
function applyScreenOrientation() {
  const mode = state.settings.appearance?.orientation || 'auto';
  api.setScreenOrientation(mode).catch((error) => console.warn('设置屏幕方向失败', error));
}

async function setupWindowState() {
  // 移动端窗口由系统全屏管理，记住尺寸没有意义（也没法恢复）。
  if (IS_MOBILE) return;
  const tauri = window.__TAURI__?.window;
  if (!tauri?.getCurrentWindow) return;
  await restoreWindowState();
  try {
    const win = tauri.getCurrentWindow();
    await win.onResized(debounceWindowSave);
    await win.onMoved(debounceWindowSave);
  } catch (error) {
    console.warn('注册窗口尺寸监听失败', error);
  }
}

/// 启动时拉取 WebDAV 包：仅当云端比本机上次同步更新时应用，失败只写控制台。
async function autoPullSync() {
  const config = state.settings.sync?.webdav;
  if (!config?.autoPull || !config.url) return;
  const url = webdavUrl(config);
  try {
    const payload = await api.webdavDownload(url, config.username, config.password, config.insecureTls);
    const bundle = JSON.parse(payload.content);
    const remoteAt = Date.parse(bundle.exportedAt || '') || 0;
    if (!remoteAt || remoteAt <= (Number(state.settings.sync.lastSyncAt) || 0)) return;
    const summary = importData(bundle);
    // 包内含登录信息时把 Cookie 注回后端。
    for (const platform of summary.accounts || []) {
      const login = loadLogin(platform);
      if (login?.cookie) await api.setCookie(platform, login.cookie).catch(() => {});
    }
    state.settings.sync.lastSyncAt = Date.now();
    saveSettings();
    toast('已从云端同步数据', 'success');
    render({ keepScroll: true, fresh: true });
  } catch (error) {
    console.warn('自动拉取云端同步失败', error);
  }
}

function init() {
  // 先装异常转发：后面初始化出的错也要能落到日志文件里。
  installLogForwarding();
  // 平台标记须在任何渲染之前写入。
  applyPlatformFlags();
  // 禁用 WebView 默认右键菜单，避免露出浏览器菜单/刷新等开发项。
  document.addEventListener('contextmenu', (event) => event.preventDefault());
  applyTheme();
  initTitlebar();
  // 接管页面里的 title：原生提示框是系统样式，跟皮肤无关。
  initTooltips();
  // 尽早应用上次选择的屏幕方向，减少启动时先按系统方向渲染再转过来的观感。
  applyScreenOrientation();
  // GPU 选择以模式文件为准，本机设置可能落后于实际启动参数。
  if (!IS_MOBILE) {
    api.gpuMode()
      .then((mode) => {
        if (!mode || state.settings.player.gpu === mode) return;
        state.settings.player.gpu = mode;
        saveSettings();
      })
      .catch(() => {});
  }
  // 写一行运行日志，便于确认页面真的执行了（出问题时看 starveil.log）。
  api.frontendLog('info', 'web', `页面已初始化，rail=${document.querySelectorAll('.rail-btn').length}`);
  document.body.dataset.cardSize = state.settings.home?.cardSize || 'medium';
  state.platform = state.settings.home?.platform && isPlatformEnabled(state.settings.home.platform) ? state.settings.home.platform : 'bilibili';
  initRail();
  window.addEventListener('simple-live:theme', refreshThemeButton);
  renderPlatformTabs();
  initGlobalShortcuts();
  initPullRefresh();
  initPageSlider();
  initOrientationLayout();
  initUnderlineTracking();
  state.page = 'home';
  state.routeParams = {};
  render({ keepScroll: false });
  setupWindowState();
  showDisclaimer();
  restartTimer();
  // 恢复各平台登录 Cookie。
  for (const platform of ACCOUNT_PLATFORMS) {
    const login = loadLogin(platform);
    if (login?.cookie) {
      api.setCookie(platform, login.cookie).catch((error) => console.warn('恢复登录态失败', platform, error));
    }
  }
  // 启动时自动拉取云端同步包（默认关闭，需在设置里显式打开）。
  setTimeout(autoPullSync, 1500);
  // 启动刷新关注状态（默认关闭）：等登录 Cookie 恢复完再发请求。
  // 关注页已挂载时走页面入口，按钮转起来、完成后就地更新；否则静默拉取。
  setTimeout(() => {
    if (!state.settings.follow?.refreshOnLaunch || !loadFollow().length) return;
    const run = followRefreshHandler || refreshFollowStatus;
    Promise.resolve(run({ silent: true })).catch((error) => console.warn('启动刷新关注失败', error));
  }, 2500);
  // 预加载分类树，切换分类页更快
  setTimeout(() => {
    const slot = categorySlot();
    if (slot.tree.length || slot.loading) return;
    slot.loading = true;
    api.categories(slot.platform)
      .then((tree) => {
        if (!slot.tree.length) slot.tree = tree;
      })
      .catch(() => {})
      .finally(() => {
        slot.loading = false;
      });
  }, 1200);
  // 系统字体清单首次枚举要一两秒，空闲时先读一次，打开字体选择时直接可用。
  setTimeout(() => listFonts(), 3000);
}

/// 启动顺序：先加载皮肤图标表，再 init。
loadSkinIcons()
  .catch(() => {})
  .then(init);
