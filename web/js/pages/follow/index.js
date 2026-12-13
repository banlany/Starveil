// 关注页入口：取数据、空态与骨架、刷新，把顶栏、筛选与列表拼成整页。
import { allFollowTags, loadFollow, state } from '../../data/store/index.js';
import { isFollowRefreshing, refreshFollowStatus as pullFollowStatus } from '../../cards/follow-refresh.js';
import { IS_MOBILE } from '../../core/platform.js';
import { showToast } from '../../ui/components/index.js';
import { dismissVeil, skeletonFollow, veil } from '../../ui/skeleton.js';
import { createFollowFilters } from './filters.js';
import { createFollowList } from './list.js';
import { followToolbarHtml, initFollowToolbar } from './toolbar.js';

/// 自动刷新防循环标记：仅本页触发的重建跳过自动刷新。
let skipAutoRefreshOnce = false;

/// 卡片模式头像边长：手机竖屏一行两张卡，62px 会把卡片撑得很高，小一号才匀称。
/// 骨架按同一尺寸画，两种卡片高度才对得上。
const GRID_AVATAR = IS_MOBILE ? 46 : 62;

/// 关注与标签的存储原文，用来判断缓存页回到前台时数据是否变过。
function dataSignature() {
  return `${localStorage.getItem('simple-live.follow.v2') || ''}\u0000${localStorage.getItem('simple-live.follow-tags.v1') || ''}`;
}

export function renderFollow(ctx) {
  const page = document.createElement('section');
  page.className = 'follow-page';
  let follows = loadFollow();
  let tags = allFollowTags();
  let platforms = [...new Set(follows.map((item) => item.platform))];
  // 存储原文即数据版本：关注、标签、开播状态任何改动都会换掉这份文本。
  let signature = dataSignature();

  page.innerHTML = `${followToolbarHtml(follows.length)}
    <div class="feed-body" id="follow-body"></div>`;

  const body = page.querySelector('#follow-body');
  const tagsBox = page.querySelector('#follow-tags');
  const filtersBox = page.querySelector('#follow-filters');
  const countBox = page.querySelector('#follow-count');

  // 刷新开播状态期间整页换成骨架：铺满一屏，刷新结束后回到最上方。
  let skeletonVeil = null;

  /// 按视口估骨架数量：卡片按列宽与约 200px 的行高，列表按 80px 一行。
  function skeletonCount(listMode) {
    const width = body.clientWidth || window.innerWidth || 1200;
    const height = window.innerHeight || 800;
    if (listMode) return Math.ceil(height / 80) + 1;
    const tile = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tile-min')) || 212;
    const cols = Math.max(1, Math.floor(width / tile));
    const rows = Math.ceil(height / (tile * 0.56 + 78)) + 1;
    return cols * rows;
  }

  function showSkeleton() {
    if (skeletonVeil) return;
    const listMode = state.followView !== 'grid';
    skeletonVeil = veil(skeletonFollow(skeletonCount(listMode), { list: listMode, avatar: GRID_AVATAR }));
    body.replaceChildren(skeletonVeil);
  }

  function dropSkeleton() {
    if (!skeletonVeil) return;
    dismissVeil(skeletonVeil);
    skeletonVeil = null;
  }

  function renderAll() {
    filters.syncFilter({ tags, platforms });
    filters.renderFilters();
    list.renderCards();
  }

  /// 数据变了就地重画：标签管理与多选浮层开着时不能被整页重建关掉。
  function reloadFollows() {
    follows = loadFollow();
    tags = allFollowTags();
    platforms = [...new Set(follows.map((item) => item.platform))];
    signature = dataSignature();
    renderAll();
  }

  const filters = createFollowFilters({
    tagsBox,
    filtersBox,
    countBox,
    onFilterChange: () => list.renderCards(),
    onReset: renderAll,
  });

  const list = createFollowList({
    body,
    getFollows: () => follows,
    getSkeletonVeil: () => skeletonVeil,
    dropSkeleton,
    onCount: (items) => filters.updateCount(items),
    onReload: reloadFollows,
    // 搜索空态里的「清除搜索条件」要先清掉关键词，再连筛选行一起重画。
    onClearSearch: () => {
      state.followFilter.keyword = '';
      renderAll();
    },
    onOpenRoom: (platform, roomId) => ctx.openRoom(platform, roomId),
    onGoHome: () => ctx.go('home'),
    avatarSize: GRID_AVATAR,
  });

  function refresh() {
    // 改标签、取消关注这类操作之后的自我重建，不算「用户进入页面」。
    skipAutoRefreshOnce = true;
    ctx.go('follow');
  }

  initFollowToolbar(page, {
    ctx,
    getFollows: () => follows,
    onReload: reloadFollows,
    onRefreshStatus: refreshFollowStatus,
    onSearch: renderAll,
    onViewChange: () => list.renderCards(),
    onPageRefresh: refresh,
  });

  // 滚到底自动续页：一页 200 位时基本用不到按钮。
  const scrollView = document.getElementById('view');
  const onFollowScroll = () => {
    // 缓存页在后台时滚动的是别页，别再续页。
    if (!scrollView || !page.isConnected) return;
    if (scrollView.scrollTop + scrollView.clientHeight > scrollView.scrollHeight - 420) list.showMore();
  };
  scrollView?.addEventListener('scroll', onFollowScroll, { passive: true });

  let alive = true;
  let refreshing = false;
  /// 统一刷新入口：页内按钮、下拉、进入页面与启动时刷新都走这里。
  /// silent 只跳过完成提示，按钮旋转与完成后的就地更新照旧。
  async function refreshFollowStatus({ silent = false } = {}) {
    if (refreshing) return;
    if (!loadFollow().length) {
      if (!silent) showToast('还没有关注的主播');
      return;
    }
    refreshing = true;
    const button = page.querySelector('#follow-refresh');
    button?.classList.add('is-loading');
    showSkeleton();
    try {
      await pullFollowStatus();
    } finally {
      refreshing = false;
      if (alive) {
        button?.classList.remove('is-loading');
        // 刷新没带回更新（失败或全部未变）时也要把骨架换成卡片。
        if (skeletonVeil) list.renderCards(false);
        // 刷新把列表换成了骨架，结果从顶部开始看。
        if (scrollView) scrollView.scrollTop = 0;
      }
    }
    if (alive && !silent) showToast('关注直播状态已刷新', 'success');
  }

  // 下拉刷新与页内按钮是同一件事：重新拉一遍主播的直播状态。
  ctx.setPullRefresh(refreshFollowStatus);
  ctx.setFollowRefresh(refreshFollowStatus);
  // 缓存页回到前台：这期间在直播间改过关注或标签，就地重画一次。
  ctx.setPageActivate(() => {
    if (!alive) return;
    if (dataSignature() === signature) return;
    reloadFollows();
  });

  // 刷新完成由事件驱动：就地换数据，不整页重建，滚动位置与筛选条件都不动。
  const onFollowUpdated = () => {
    if (!alive || !page.isConnected) return;
    follows = loadFollow();
    tags = allFollowTags();
    signature = dataSignature();
    list.renderCards(false);
  };
  window.addEventListener('simple-live:follow-updated', onFollowUpdated);

  // 顶栏吸顶：哨兵离开视口时补分隔阴影。
  const sticky = page.querySelector('#follow-sticky');
  const sentinel = page.querySelector('#follow-sentinel');
  let stickyObserver = null;
  if (sticky && sentinel && typeof IntersectionObserver === 'function') {
    stickyObserver = new IntersectionObserver(
      (entries) => {
        sticky.classList.toggle('is-stuck', !entries[0].isIntersecting);
      },
      { threshold: 0 }
    );
    stickyObserver.observe(sentinel);
  }

  document.getElementById('view').appendChild(page);
  renderAll();
  // 开播状态要联网才知道：这一趟刷新期间先换成骨架，回来后换成卡片。
  const skipAutoRefresh = skipAutoRefreshOnce;
  skipAutoRefreshOnce = false;
  const willRefresh = state.settings.follow?.autoRefresh && follows.length && !skipAutoRefresh;
  if (willRefresh || isFollowRefreshing()) {
    showSkeleton();
    if (willRefresh) {
      // 骨架先进 DOM，再发请求；请求期间骨架已经在屏幕上。
      setTimeout(() => {
        if (alive) refreshFollowStatus({ silent: true });
      }, 0);
    }
  }
  return () => {
    alive = false;
    ctx.setPullRefresh(null);
    ctx.setFollowRefresh(null);
    ctx.setPageActivate(null);
    window.removeEventListener('simple-live:follow-updated', onFollowUpdated);
    stickyObserver?.disconnect();
    scrollView?.removeEventListener('scroll', onFollowScroll);
  };
}
