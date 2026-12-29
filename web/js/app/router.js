// 路由核心：页面栈与层级地址、页面挂载与缓存、唯一的返回出口。
import { ALL_PLATFORMS, normalizePlatform } from '../data/api/index.js';
import { categorySlot, homeSlot, resetSearchState, state } from '../data/store/index.js';
import { buttonHtml, dismissOverlays, escapeHtml } from '../ui/components/index.js';
import { icon } from '../ui/icons.js';
import { addEnterClass } from '../core/motion.js';
import { clearSwipeState } from '../ui/page-slide.js';
import { forgetCovers, resumeCovers, trimCovers } from '../data/image-cache.js';
import {
  dropPage,
  dropPagesAbove,
  dropPagesWhere,
  hasPageCache,
  keepPage,
  setPageDispose,
  setPagePath,
  startPageSweep,
  takePage,
} from './pager.js';
import { PAGES, cacheKeyOf, levelOf, titleOf } from './entries.js';
import {
  putHandlers,
  runCleanup,
  setActivate,
  setFollowRefresh,
  setHomeRefresh,
  setPullRefresh,
  takeHandlers,
} from './handlers.js';
import {
  renderChrome,
  resetSlide,
  selectCategoryFavorites,
  selectCategoryPlatform,
  selectPlatform,
  setHomeRefreshing,
  syncPlatformTabs,
} from './chrome/index.js';

const view = document.getElementById('view');

const backStack = [];
// 层级地址：从一级页到当前页。同层跳转（直播间换直播间）替换当前项，不叠一层，
// 所以长度不再与 backStack 对应，返回时用栈项里存的副本还原。
// 只存标题，缓存决策看 level，界面显示看 title（「其他设置 → 内存管理」）。
let pagePath = [];
// 进房前所在的一级页面，即退出直播间后的返回目标。
let roomRoot = 'home';
let roomRootParams = {};
// 进入第一个直播间时的返回栈深度与地址；退出时恢复到这两份。
let roomStackDepth = 0;
let roomRootPath = [];
let currentKey = '';
const scrollPositions = new Map();
const SCROLL_POSITION_LIMIT = 64;

// 当前页：{ route, platform, categoryView, params, node, cleanup, scroll, ... }。
let currentPage = null;

const ctx = {
  go,
  back,
  exitRoom,
  refresh: () => render({ keepScroll: false, fresh: true }),
  route: () => state.page,
  params: () => state.routeParams,
  /// 只改当前路由的参数，不重画（页内切换用）。
  /// 宽屏设置页靠它切分区，层级地址要跟着变。
  patchParams(patch) {
    const before = levelOf(state.page, state.routeParams);
    state.routeParams = { ...state.routeParams, ...patch };
    const after = levelOf(state.page, state.routeParams);
    const title = titleOf(state.page, state.routeParams);
    if (after > before) pagePath.push(title);
    else if (after < before) pagePath = pagePath.slice(0, Math.max(1, pagePath.length - 1));
    else if (pagePath.length) pagePath[pagePath.length - 1] = title;
    syncPagePath();
  },
  selectPlatform,
  selectCategoryFavorites,
  selectCategoryPlatform,
  openRoom,
  openCategoryRooms,
  setHomeRefresh,
  setHomeRefreshing,
  setPullRefresh,
  setFollowRefresh,
  setPageActivate: setActivate,
};

function routeKey(route, params) {
  return `${route}:${JSON.stringify(params || {})}`;
}

/// 把地址同步给显示层。
function syncPagePath() {
  setPagePath(pagePath);
}

function go(route, params = {}, options = {}) {
  if (!PAGES[route]) return;
  const nextKey = routeKey(route, params);
  if (nextKey === routeKey(state.page, state.routeParams)) {
    if (!options.keepScroll) render({ keepScroll: options.keepScroll });
    return;
  }
  const nextLevel = levelOf(route, params);
  const prevLevel = state.page ? levelOf(state.page, state.routeParams) : 0;
  const prevPath = [...pagePath];
  if (nextLevel === 1) {
    // 一级页是新起点：清空来路，地址只剩这一页。
    backStack.length = 0;
    pagePath = [];
  } else if (options.replace) {
    // 替换当前地址并回到目标层：把比它更深（含同层）的来路一并弹掉，
    // 否则返回栈里会留下一条指向已经被替换掉的页面的记录。
    while (backStack.length && levelOf(backStack[backStack.length - 1].route, backStack[backStack.length - 1].params) >= nextLevel) {
      backStack.pop();
    }
  } else if (state.page) {
    // 来路连地址一起存：同层跳转（直播间换直播间）不再叠加层级，返回时要能还原。
    backStack.push({ route: state.page, params: state.routeParams, key: currentKey, path: prevPath });
    if (backStack.length > 40) backStack.shift();
  }
  // 从别的页面进分类时先落在书签；书签与平台分区树各自有缓存，互不影响。
  if (route === 'category' && state.page !== 'category') {
    state.categoryView = 'favorites';
  }
  state.page = route;
  state.routeParams = params;
  const title = titleOf(route, params);
  // 地址与返回栈同步：新开一层压一项，同层与替换都换掉当前项。
  if (nextLevel === 1) pagePath = [title];
  else if (nextLevel === prevLevel || options.replace) pagePath = [...prevPath.slice(0, -1), title];
  else pagePath = [...prevPath, title];
  if (!pagePath.length) pagePath = [title];
  syncPagePath();
  render({ keepScroll: options.keepScroll });
}

/// 当前页面是否还有上一层：决定界面是否画返回箭头、返回键是否生效。
function canGoBack() {
  if (state.page === 'room') return true;
  return backStack.length > 0;
}

/// 全应用唯一的返回出口：返回箭头、Esc、Alt+←、安卓返回键都走这里。
function back() {
  // 直播间：无论换过几次房间，返回一律回到进房前的页面，不逐层退历史。
  if (state.page === 'room') {
    exitRoom();
    return;
  }
  const previous = backStack.pop();
  if (!previous) {
    state.page = 'home';
    state.routeParams = {};
    pagePath = [titleOf('home', {})];
    syncPagePath();
    render({ dir: 'back' });
    return;
  }
  state.page = previous.route;
  state.routeParams = previous.params;
  // 地址回到来路当时的样子（直播间之间是同层，靠栈里存的副本还原）。
  pagePath = previous.path ? [...previous.path] : pagePath.slice(0, -1);
  if (!pagePath.length) pagePath = [titleOf(previous.route, previous.params)];
  syncPagePath();
  render({ keepScroll: true, dir: 'back' });
}

function exitRoom() {
  // 返回：回到进入直播间前的一级页面，并保留更早的来路。
  if (roomStackDepth >= 0 && roomStackDepth < backStack.length) {
    backStack.length = roomStackDepth;
  }
  state.page = roomRoot && PAGES[roomRoot] ? roomRoot : 'home';
  state.routeParams = roomRoot && PAGES[roomRoot] ? roomRootParams : {};
  pagePath = roomRootPath.length ? [...roomRootPath] : pagePath.slice(0, backStack.length + 1);
  if (!pagePath.length) pagePath = [titleOf(state.page, state.routeParams)];
  syncPagePath();
  // 退回列表不播入场：列表是刚离开不久的那一页，重淡一次像闪屏。
  render({ keepScroll: true, animate: false });
}

function openRoom(platform, roomId) {
  platform = normalizePlatform(platform);
  if (!ALL_PLATFORMS.includes(platform)) return;
  // 只有从非直播间页面进来时才更新根页面；直播间之间跳转保持原来的根。
  if (state.page && state.page !== 'room') {
    roomRoot = state.page;
    roomRootParams = state.routeParams;
    roomStackDepth = backStack.length;
    roomRootPath = [...pagePath];
  }
  // 同平台进房（从搜索结果/首页点卡片）不要动缓存，否则返回后列表和关键词都没了。
  const platformChanged = platform !== state.platform;
  state.platform = platform;
  if (platformChanged) {
    // 切换平台时清掉上一平台的列表缓存。
    resetSearchState();
    syncPlatformTabs();
  }
  // 直播间之间跳转只换当前房间：不记来路，地址也不叠一层（返回直接回进房前的页面）。
  go('room', { platform, roomId: String(roomId) }, { replace: state.page === 'room' });
}

function openCategoryRooms(params) {
  go('categoryRooms', params);
}

// ------------------------------------------------------------ 页面缓存

/// 把当前页从 view 上摘下来：资源页连同监听与刷新入口一起留在缓存里，其余销毁。
/// 返回留在缓存里的页面节点，交给调用方回收它的封面。
function stashPage() {
  const leaving = currentPage;
  currentPage = null;
  if (!leaving) return null;
  const cacheKey = cacheKeyOf(leaving.route, leaving);
  // 直播间持有播放与弹幕连接、错误页也没有可复用的节点，都不进缓存。
  // 低内存档离开即释放，回来重新请求。
  if (!cacheKey || !leaving.node || !hasPageCache()) {
    forgetCovers(leaving.node);
    runCleanup(leaving.cleanup);
    return null;
  }
  leaving.scroll = view.scrollTop;
  // 层级跟着页面走：回到上层时按它判断谁能留。
  leaving.level = levelOf(leaving.route, leaving.params);
  // 从这一刻开始算保留时长：到期整页销毁，再进来重新加载。
  leaving.awayAt = Date.now();
  // 页面注册的动作跟着页面走，切回时还给顶栏按钮与下拉手势。
  Object.assign(leaving, takeHandlers());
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

// 屏蔽名单一变，缓存里的列表页还挂着旧卡片：整页释放，回来按新的名单重新过滤。
window.addEventListener('simple-live:blocked', () => {
  dropPagesWhere((entry) => entry.route === 'home' || entry.route === 'category' || entry.route === 'categoryRooms');
});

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
  resetSlide();
  const leavingScroll = view.scrollTop;
  const leavingNode = stashPage();
  // 回到上层：比这一页更深的页面整批释放，不再留在缓存里。
  dropPagesAbove(levelOf(state.page, state.routeParams));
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
    cached.node.classList.remove('page-enter', 'back', 'room-enter');
    for (const card of cached.node.querySelectorAll('.cards-in')) card.classList.remove('cards-in');
    putHandlers(cached);
    currentPage = cached;
    // 页面没离开过，退回原来的滚动位置。
    view.scrollTop = cached.scroll || 0;
    resumeCovers();
    // 回到前台的页面自己判断要不要补数据，不重画整页。
    cached.activate?.();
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
      view.innerHTML = `<div class="page-error" style="margin:40px"><span>页面渲染失败：${escapeHtml(error)}</span>${buttonHtml({ label: '回到首页', small: true, id: 'render-retry' })}</div>`;
      view.querySelector('#render-retry')?.addEventListener('click', () => go('home'));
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
  if (animate && pageEl) {
    if (state.page === 'room') {
      // 直播间按区块入场：画面、聊天区、控制条同一条淡入。
      addEnterClass(pageEl, 'room-enter');
    } else {
      addEnterClass(pageEl, 'page-enter');
      if (dir === 'back') addEnterClass(pageEl, 'back');
    }
  } else if (pageEl) {
    // 从缓存取回的页面带着上次的入场 class，挂回文档会重播，这里摘掉。
    pageEl.classList.remove('page-enter', 'back', 'room-enter');
  }
  // 新页挂好后再回收：此刻离开的页面已脱离文档，封面能按保留数释放。
  trimCovers(leavingNode);
}

/// 启动时落到首页。
export function start() {
  state.page = 'home';
  state.routeParams = {};
  pagePath = [titleOf('home', {})];
  syncPagePath();
  render({ keepScroll: false });
}

export { back, canGoBack, ctx, dropPagesWhere, go, openRoom, render };
