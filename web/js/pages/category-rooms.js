// 二级分类下的直播间列表。
import { api } from '../api.js';
import { icon } from '../icons.js';
import { state } from '../store.js';
import { isCategoryFavorite, toggleCategoryFavorite } from '../category-favorites.js';
import { emptyState, loadMore, roomCard, skeletonGrid, spinner, toast } from '../ui.js';

export function renderCategoryRooms(ctx, params) {
  const context = {
    platform: params.platform || state.platform,
    parentId: params.parentId || '',
    subId: params.subId || '',
    name: params.name || '全部直播',
    parentName: params.parentName || '',
    // 分区图标：加入常看时一并存下来，常看卡片用它。
    pic: params.pic || '',
  };
  state.categoryRooms = {
    ...state.categoryRooms,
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

  // 常看：把当前二级分区加入/移出本机的常看列表。
  const favButton = document.createElement('button');
  favButton.className = 'icon-btn';
  const paintFavorite = () => {
    const on = isCategoryFavorite(context.platform, context.subId);
    favButton.classList.toggle('is-on', on);
    favButton.title = on ? '取消常看' : '加入常看';
    favButton.innerHTML = icon('star', 18);
  };
  if (context.subId) {
    paintFavorite();
    favButton.addEventListener('click', () => {
      const on = toggleCategoryFavorite(context);
      paintFavorite();
      toast(on ? `已把「${context.name}」加入常看` : '已取消常看', 'success');
    });
  }

  body.appendChild(skeletonGrid(16));
  const tail = document.createElement('div');
  body.appendChild(tail);

  // 列表只追加，不整表重建：重建会让所有卡片重新加载封面，看起来是整页闪一下。
  let grid = null;

  function cardOptions() {
    return {
      onOpen: (room) => ctx.openRoom(room.platform || context.platform, room.room_id),
      favorite: (room) => ctx.isFollowing(room.platform || context.platform, room.room_id),
      favoriteToggle: (room) => ctx.followFromCard(room),
    };
  }

  function appendRooms(rooms) {
    if (!grid) {
      grid = document.createElement('div');
      grid.className = 'room-grid';
      body.replaceChildren(grid, tail);
    }
    if (!rooms.length) return;
    const options = cardOptions();
    const fragment = document.createDocumentFragment();
    rooms.forEach((room, index) => {
      const card = roomCard(room, options);
      card.style.setProperty('--card-delay', (2.5 * (1 - Math.pow(0.95, index))).toFixed(4));
      fragment.appendChild(card);
    });
    grid.appendChild(fragment);
  }

  function renderTail() {
    tail.innerHTML = '';
    if (state.categoryRooms.loading) {
      tail.appendChild(spinner(state.categoryRooms.page ? '正在加载更多…' : '正在加载直播间…'));
    } else if (state.categoryRooms.error) {
      const error = document.createElement('div');
      error.className = 'page-error';
      error.innerHTML = `<span>${escape(state.categoryRooms.error)}</span><button class="btn small">重试</button>`;
      error.querySelector('button').addEventListener('click', () => load(true));
      tail.appendChild(error);
    } else if (!state.categoryRooms.items.length) {
      tail.replaceChildren(
        emptyState({ iconName: 'live', title: '这个分类下还没有直播', text: '换一个分类，或者稍后再来看看。' })
      );
    } else if (state.categoryRooms.done) {
      const end = document.createElement('div');
      end.className = 'list-end';
      end.textContent = '没有更多直播了';
      tail.appendChild(end);
    } else {
      const more = loadMore('加载更多');
      more.addEventListener('click', () => load(false));
      tail.appendChild(more);
    }
  }

  // 切分类时旧请求可能还在路上：用序号丢弃过期结果，reset 也要能打断在途请求。
  let loadToken = 0;

  async function load(reset, spin = false) {
    if (!reset && state.categoryRooms.loading) return;
    const token = ++loadToken;
    if (spin) setSpinning(true);
    if (reset) {
      state.categoryRooms.items = [];
      state.categoryRooms.page = 0;
      state.categoryRooms.done = false;
      state.categoryRooms.error = '';
      grid = null;
      body.replaceChildren(skeletonGrid(16), tail);
    }
    state.categoryRooms.loading = true;
    renderTail();
    const nextPage = state.categoryRooms.page + 1;
    try {
      const items = await api.categoryRooms(
        context.platform,
        context.parentId,
        context.subId,
        context.name,
        nextPage
      );
      if (ctx.route() !== 'categoryRooms' || token !== loadToken) return;
      const seen = new Set(state.categoryRooms.items.map((room) => room.room_id));
      const fresh = items.filter((room) => !seen.has(room.room_id)).map((room) => ({ ...room, platform: context.platform }));
      state.categoryRooms.items.push(...fresh);
      state.categoryRooms.page = nextPage;
      state.categoryRooms.done = fresh.length < 12;
      appendRooms(fresh);
    } catch (error) {
      if (token !== loadToken) return;
      state.categoryRooms.error = String(error);
    } finally {
      if (spin) setSpinning(false);
      // 先复位 loading 再画页脚：renderTail 用 loading 决定显示转圈还是按钮，
      // 顺序反了页脚会一直停在「正在加载更多」。
      if (token === loadToken) {
        state.categoryRooms.loading = false;
        renderTail();
      }
    }
  }

  // 手动刷新期间图标跟着转，并挡住重复点击。
  function setSpinning(on) {
    for (const button of [refreshButton, fab]) {
      button.classList.toggle('is-loading', on);
      button.disabled = on;
    }
  }

  function refresh() {
    toast('正在刷新分类直播…');
    load(true, true);
  }
  fab.addEventListener('click', refresh);
  refreshButton.addEventListener('click', refresh);
  // 下拉刷新复用同一个动作（会 re-toast 一次，但数据确实重新拉了）。
  ctx.setPullRefresh(() => load(true));

  document.getElementById('view').appendChild(page);
  load(false);

  const view = document.getElementById('view');
  const onScroll = () => {
    if (state.categoryRooms.loading || state.categoryRooms.done) return;
    if (view.scrollTop < 140) return;
    if (view.scrollTop + view.clientHeight > view.scrollHeight - 420) load(false);
  };
  view.addEventListener('scroll', onScroll, { passive: true });

  return {
    header: { title: context.name, extra: context.subId ? [favButton, refreshButton] : [refreshButton] },
    cleanup: () => {
      ctx.setPullRefresh(null);
      view.removeEventListener('scroll', onScroll);
    },
  };
}

function escape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
