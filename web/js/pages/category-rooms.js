// 二级分类下的直播间列表。
import { api } from '../api.js';
import { filterBlocked } from '../blocked.js';
import { icon } from '../icons.js';
import { state } from '../store.js';
import { isCategoryFavorite, toggleCategoryFavorite } from '../category-favorites.js';
import { btn, emptyState, loadMore, roomCard, skeletonGrid, spinner, toast } from '../ui.js';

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
      toast(on ? `已把「${context.name}」加入书签` : '已取消书签', 'success');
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
      block: true,
    };
  }

  function appendRooms(rooms) {
    if (!grid) {
      grid = document.createElement('div');
      grid.className = 'room-grid';
      body.replaceChildren(grid, tail);
    }
    // 屏蔽只影响列表展示：数据槽里仍留着原条目，解除屏蔽后重新进页面就能回来。
    const visible = filterBlocked(rooms, context.platform);
    if (!visible.length) return;
    const options = cardOptions();
    const fragment = document.createDocumentFragment();
    visible.forEach((room, index) => {
      const card = roomCard(room, options);
      card.style.setProperty('--card-delay', (2.5 * (1 - Math.pow(0.95, index))).toFixed(4));
      fragment.appendChild(card);
    });
    grid.appendChild(fragment);
  }

  /// 网格里还剩几张卡：用来区分「没有更多了」和「这一批全被屏蔽」。
  const shownCount = () => grid?.children.length || 0;

  function renderTail() {
    tail.innerHTML = '';
    if (slot.loading) {
      tail.appendChild(spinner(slot.page ? '正在加载更多…' : '正在加载直播间…'));
    } else if (slot.error) {
      const error = document.createElement('div');
      error.className = 'page-error';
      error.innerHTML = `<span>${escape(slot.error)}</span>${btn({ label: '重试', small: true })}`;
      error.querySelector('button').addEventListener('click', () => load(true));
      tail.appendChild(error);
    } else if (!slot.items.length) {
      tail.replaceChildren(
        emptyState({ iconName: 'live', title: '这个分类下还没有直播', text: '换一个分类，或者稍后再来看看。' })
      );
    } else if (!shownCount()) {
      tail.replaceChildren(
        emptyState({
          iconName: 'ban',
          title: '这个分类下的主播都被屏蔽了',
          text: '继续加载其它直播间，或到屏蔽设置里解除。',
          actionLabel: '屏蔽设置',
          onAction: () => ctx.go('settings', { section: 'blocked' }),
        })
      );
    } else if (slot.done) {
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
    if (!reset && slot.loading) return;
    const token = ++loadToken;
    if (spin) setSpinning(true);
    if (reset) {
      slot.items = [];
      slot.page = 0;
      slot.done = false;
      slot.error = '';
      grid = null;
      body.replaceChildren(skeletonGrid(16), tail);
    }
    slot.loading = true;
    renderTail();
    const nextPage = slot.page + 1;
    try {
      const items = await api.categoryRooms(
        context.platform,
        context.parentId,
        context.subId,
        context.name,
        nextPage
      );
      if (ctx.route() !== 'categoryRooms' || token !== loadToken) return;
      const seen = new Set(slot.items.map((room) => room.room_id));
      const fresh = items.filter((room) => !seen.has(room.room_id)).map((room) => ({ ...room, platform: context.platform }));
      slot.items.push(...fresh);
      slot.page = nextPage;
      slot.done = fresh.length < 12;
      appendRooms(fresh);
    } catch (error) {
      if (token !== loadToken) return;
      slot.error = String(error);
    } finally {
      if (spin) setSpinning(false);
      // 先复位 loading 再画页脚：renderTail 用 loading 决定显示转圈还是按钮，
      // 顺序反了页脚会一直停在「正在加载更多」。
      if (token === loadToken) {
        slot.loading = false;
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
    if (slot.loading || slot.done) return;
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
