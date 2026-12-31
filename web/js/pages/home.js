// 首页：平台热门推荐，分页加载；追加时只插入新卡片，不重建网格。
import { api } from '../data/api/index.js';
import { icon, PLATFORM_META } from '../ui/icons.js';
import { createRoomFeed } from '../cards/room-feed.js';
import { homeSlot, state } from '../data/store/index.js';
import { skeletonGrid } from '../ui/skeleton.js';

// 后端错误常带完整 URL 与多层前缀，状态行只留前两段，够定位又不撑破版面；
// 完整原文留给 title 与日志。
function shortError(text) {
  const head = String(text)
    .split('：')
    .slice(0, 2)
    .join('：')
    .replace(/\s+/g, ' ')
    .trim();
  return head.length > 48 ? `${head.slice(0, 48)}…` : head;
}

export function renderHome(ctx) {
  // 页面绑定自己的数据槽：在后台时也能继续收数据，切回来直接是这一份。
  const slot = homeSlot();
  let disposed = false;
  const page = document.createElement('section');
  page.className = 'home-page';
  page.innerHTML = `
    <div class="home-status">
      <span class="dot-live"><span class="status-label">${PLATFORM_META[slot.platform]?.name || ''} 热门直播</span></span>
      <span class="home-status-actions">
        <button class="status-retry" hidden>重试</button>
        <span class="sort">${icon('flame', 13)}<span>按人气排序</span></span>
      </span>
    </div>
    <div class="page-pad" id="home-body"></div>`;
  const body = page.querySelector('#home-body');
  const status = page.querySelector('.home-status');
  const statusLabel = page.querySelector('.status-label');
  const retry = page.querySelector('.status-retry');
  const view = document.getElementById('view');

  // 请求失败时灯变红、把错误写在灯后面，占位卡片留着；不整页替换成错误条。
  const paintStatus = () => {
    const failed = Boolean(slot.error);
    status.classList.toggle('is-error', failed);
    status.title = failed ? slot.error : '';
    statusLabel.textContent = failed
      ? shortError(slot.error)
      : `${PLATFORM_META[slot.platform]?.name || ''} 热门直播`;
    retry.hidden = !failed;
  };
  paintStatus();

  const tail = document.createElement('div');
  tail.className = 'home-tail';

  const feed = createRoomFeed({
    body,
    tail,
    slot,
    platform: () => slot.platform,
    fetchPage: (nextPage) => api.recommend(slot.platform, nextPage),
    onOpen: (room) => ctx.openRoom(room.platform || slot.platform, room.room_id),
    skeleton: () => skeletonGrid(14),
    // 本页没有新条目才算到底（抖音每页只有十几条）。
    doneWhen: ({ fresh, nextPage }) =>
      state.settings.home.showMore === false || fresh.length === 0 || nextPage >= 12,
    // 关掉「加载更多」后即使数据槽还是旧的，也不再给按钮。
    isDone: () => slot.done || state.settings.home.showMore === false,
    isStale: () => disposed,
    onPaint: paintStatus,
    onReset: () => {
      slot.loadedAt = 0;
    },
    onLoaded: () => {
      slot.loadedAt = Date.now();
    },
    // 失败信息只在顶栏状态行出现，不在页脚重复。
    errorInTail: false,
    formatError: (error) => `加载失败：${String(error)}`,
    texts: {
      loadingFirst: '正在加载热门直播…',
      loadingMore: '正在加载更多…',
      empty: null,
      blocked: {
        iconName: 'ban',
        title: '这一批主播或分区都被屏蔽了',
        text: '继续加载其它直播间，或到屏蔽设置里解除。',
        actionLabel: '屏蔽设置',
        onAction: () => ctx.go('settings', { section: 'blocked' }),
        compact: true,
      },
      done: () =>
        state.settings.home.showMore === false
          ? '已关闭自动加载更多 · 点上方刷新重新拉取'
          : '已经到底了 · 下拉刷新看看新的直播',
      more: '加载更多',
    },
  });

  const load = (reset) => feed.load(reset);
  retry.addEventListener('click', () => load(slot.items.length === 0));

  /// 数据放久了换一批：首次渲染与切回这个页面时都检查一次。
  const refreshIfStale = () => {
    if (!state.settings.home.autoRefresh) return;
    if (Date.now() - (slot.loadedAt || 0) <= 120_000) return;
    load(true);
  };

  if (!slot.items.length) {
    load(false);
  } else {
    refreshIfStale();
  }

  // 刷新动作由页面提供，按钮由 app.js 管理。
  const refreshHome = () => {
    if (slot.loading) return;
    ctx.setHomeRefreshing(true);
    if (page.isConnected) view.scrollTop = 0;
    return load(true).finally(() => ctx.setHomeRefreshing(false));
  };
  ctx.setHomeRefresh(refreshHome);
  // 下拉刷新走同一个动作：两个入口刷的是同一份数据，不会互相打架。
  ctx.setPullRefresh(refreshHome);
  // 缓存页回到前台时只补数据，不重画。
  ctx.setPageActivate(refreshIfStale);

  view.appendChild(page);

  // 不自动追加下一页，由用户点击「加载更多」触发。
  return () => {
    disposed = true;
    ctx.setHomeRefresh(null);
    ctx.setPullRefresh(null);
    ctx.setPageActivate(null);
  };
}
