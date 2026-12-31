// 二级分类下的直播间列表。
import { api } from '../data/api/index.js';
import { icon } from '../ui/icons.js';
import { state } from '../data/store/index.js';
import { isAreaBlocked, toggleBlockArea } from '../cards/blocked.js';
import { isCategoryFavorite, toggleCategoryFavorite } from '../cards/favorites.js';
import { createRoomFeed } from '../cards/room-feed.js';
import { createEmptyState, showToast } from '../ui/components/index.js';
import { skeletonGrid } from '../ui/skeleton.js';

export function renderCategoryRooms(ctx, params) {
  const context = {
    platform: params.platform || state.platform,
    parentId: params.parentId || '',
    subId: params.subId || '',
    name: params.name || '全部直播',
    parentName: params.parentName || '',
    // 分区图标：加入书签时一并存下来，书签卡片用它。
    pic: params.pic || '',
  };
  // 页面自己的数据槽：每个分区页各持一份，缓存回来不会串到别的分区。
  const slot = {
    items: [],
    page: 0,
    loading: false,
    done: false,
    title: context.name,
    parentId: context.parentId,
    subId: context.subId,
    error: '',
  };

  const page = document.createElement('section');
  page.className = 'subpage category-rooms-page';
  page.innerHTML = `
    <div class="subpage-body category-rooms-body" id="cat-body"></div>
    <button class="floating-refresh" id="cat-fab" title="刷新">${icon('refresh', 20)}</button>`;
  const body = page.querySelector('#cat-body');
  const fab = page.querySelector('#cat-fab');
  // 顶栏的刷新由外壳绘制，这里只交出去节点与处理函数。
  const refreshButton = document.createElement('button');
  refreshButton.className = 'icon-btn';
  refreshButton.title = '刷新';
  refreshButton.innerHTML = icon('refresh', 18);

  // 书签：把当前二级分区加入/移出本机的书签列表。
  const favButton = document.createElement('button');
  favButton.className = 'icon-btn';
  const paintFavorite = () => {
    const on = isCategoryFavorite(context.platform, context.subId);
    favButton.classList.toggle('is-on', on);
    favButton.title = on ? '取消书签' : '加入书签';
    favButton.innerHTML = icon('bookmark', 18);
  };
  if (context.subId) {
    paintFavorite();
    favButton.addEventListener('click', () => {
      const on = toggleCategoryFavorite(context);
      paintFavorite();
      showToast(on ? `已把「${context.name}」加入书签` : '已取消书签', 'success');
    });
  }

  // 分区屏蔽：把当前分区从主页与分区直播里隐藏，入口与书签并排。
  const areaBlocked = Boolean(context.subId && isAreaBlocked(context.platform, context.name));
  const blockButton = document.createElement('button');
  blockButton.className = 'icon-btn';
  if (context.subId) {
    blockButton.classList.toggle('is-on', areaBlocked);
    blockButton.title = areaBlocked ? '取消屏蔽此分区' : '屏蔽此分区';
    blockButton.innerHTML = icon('ban', 18);
    blockButton.addEventListener('click', () => {
      const blocked = toggleBlockArea(context.platform, context.name);
      showToast(blocked ? `已屏蔽分区「${context.name}」` : `已取消屏蔽分区「${context.name}」`, 'success');
      ctx.refresh();
    });
  }

  if (areaBlocked) {
    fab.remove();
    body.appendChild(
      createEmptyState({
        iconName: 'ban',
        title: '已屏蔽这个分区',
        text: '被屏蔽的分区不会出现在主页与分区直播；解除屏蔽后可以继续查看这里的直播。',
        actionLabel: '解除屏蔽',
        onAction: () => {
          toggleBlockArea(context.platform, context.name);
          showToast(`已取消屏蔽分区「${context.name}」`, 'success');
          ctx.refresh();
        },
      })
    );
    document.getElementById('view').appendChild(page);
    return {
      header: { title: context.name, extra: [favButton, blockButton] },
      cleanup: () => {},
    };
  }

  const tail = document.createElement('div');

  const feed = createRoomFeed({
    body,
    tail,
    slot,
    platform: () => context.platform,
    fetchPage: (nextPage) =>
      api.categoryRooms(context.platform, context.parentId, context.subId, context.name, nextPage),
    onOpen: (room) => ctx.openRoom(room.platform || context.platform, room.room_id),
    skeleton: () => skeletonGrid(16),
    isStale: () => ctx.route() !== 'categoryRooms',
    texts: {
      loadingFirst: '正在加载直播间…',
      loadingMore: '正在加载更多…',
      empty: { iconName: 'live', title: '这个分类下还没有直播', text: '换一个分类，或者稍后再来看看。' },
      blocked: {
        iconName: 'ban',
        title: '这个分类下的主播或分区都被屏蔽了',
        text: '继续加载其它直播间，或到屏蔽设置里解除。',
        actionLabel: '屏蔽设置',
        onAction: () => ctx.go('settings', { section: 'blocked' }),
      },
      done: '没有更多直播了',
      more: '加载更多',
    },
  });

  // 手动刷新期间图标跟着转，并挡住重复点击。
  function setSpinning(on) {
    for (const button of [refreshButton, fab]) {
      button.classList.toggle('is-loading', on);
      button.disabled = on;
    }
  }

  async function refresh() {
    showToast('正在刷新分类直播…');
    setSpinning(true);
    try {
      await feed.load(true);
    } finally {
      setSpinning(false);
    }
  }
  fab.addEventListener('click', refresh);
  refreshButton.addEventListener('click', refresh);
  // 下拉刷新复用同一个动作（会 re-toast 一次，但数据确实重新拉了）。
  ctx.setPullRefresh(() => feed.load(true));

  document.getElementById('view').appendChild(page);
  feed.load(false);

  const view = document.getElementById('view');
  const onScroll = () => {
    if (slot.loading || slot.done) return;
    if (view.scrollTop < 140) return;
    if (view.scrollTop + view.clientHeight > view.scrollHeight - 420) feed.load(false);
  };
  view.addEventListener('scroll', onScroll, { passive: true });

  return {
    header: { title: context.name, extra: context.subId ? [favButton, blockButton, refreshButton] : [refreshButton] },
    cleanup: () => {
      ctx.setPullRefresh(null);
      view.removeEventListener('scroll', onScroll);
    },
  };
}
