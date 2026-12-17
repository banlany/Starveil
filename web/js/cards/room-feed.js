// 分页直播列表：首页与二级分类共用。
// 只追加卡片、不重建网格；屏蔽只影响展示，数据槽里保留原条目。
import { filterBlocked } from './blocked.js';
import { buttonHtml, createEmptyState, escapeHtml, createLoadMore, createRoomCard, createSpinner } from '../ui/components/index.js';
import { dismissVeil, fitSkeletons, skeletonGrid, veil } from '../ui/skeleton.js';

/// slot 由调用方持有（缓存页各一份），含 items / page / loading / done / error。
/// texts：{ loadingFirst, loadingMore, empty, blocked, done, more }；
/// empty 传 null 表示空列表不画提示（首页由顶栏状态行兜住）。
export function createRoomFeed({
  body,
  tail,
  slot,
  platform,
  fetchPage,
  onOpen,
  pageSize = 12,
  skeleton = () => skeletonGrid(14),
  errorInTail = true,
  formatError = (error) => String(error),
  doneWhen = ({ fresh }) => fresh.length < pageSize,
  isDone = () => slot.done,
  isStale,
  onPaint,
  onReset,
  onLoaded,
  texts = {},
}) {
  let grid = null;
  let skeletonVeil = null;
  // 重置会打断在途请求：序号一变，旧结果直接丢弃。
  let loadToken = 0;

  // 骨架绝对定位盖在列表上，正片在它下面占位，两者交叉时不跳位。
  body.classList.add('feed-body');

  function showSkeleton() {
    skeletonVeil = veil(skeleton());
    body.replaceChildren(skeletonVeil, tail);
    fitSkeletons(skeletonVeil);
  }

  /// 正片已经挂好，骨架淡出后移除；淡出期间它仍盖着正片。
  function dropSkeleton() {
    if (!skeletonVeil) return;
    dismissVeil(skeletonVeil);
    skeletonVeil = null;
  }

  function makeGrid() {
    if (!grid) {
      grid = document.createElement('div');
      grid.className = 'room-grid';
      if (skeletonVeil) body.replaceChildren(grid, skeletonVeil, tail);
      else body.replaceChildren(grid, tail);
    }
    return grid;
  }

  function appendRooms(rooms, animate = true) {
    // 网格先建出来：整批都被屏蔽时也不会只剩一片空白，尾部提示才有地方可挂。
    const target = makeGrid();
    const visible = filterBlocked(rooms, platform());
    if (!visible.length) return;
    const fragment = document.createDocumentFragment();
    for (const room of visible) {
      const card = createRoomCard(room, { onOpen, block: true });
      // 同一批同一时刻淡入，播完摘掉标记，缓存页挂回时不重播。
      if (animate) {
        card.classList.add('cards-in');
        card.addEventListener('animationend', (event) => {
          if (event.target === card) card.classList.remove('cards-in');
        });
      }
      fragment.appendChild(card);
    }
    target.appendChild(fragment);
  }

  /// 网格里还剩几张卡：用来区分「加载到底」与「这一批全被屏蔽」。
  const shownCount = () => grid?.children.length || 0;

  function renderTail() {
    tail.replaceChildren();
    onPaint?.();
    if (slot.loading) {
      tail.appendChild(createSpinner(slot.page ? texts.loadingMore : texts.loadingFirst));
      return;
    }
    if (slot.error) {
      // 首页把失败写在顶栏状态行，页脚留空，占位卡片保持原样。
      if (!errorInTail) return;
      const box = document.createElement('div');
      box.className = 'page-error';
      box.innerHTML = `<span>${escapeHtml(slot.error)}</span>${buttonHtml({ label: '重试', small: true })}`;
      box.querySelector('button').addEventListener('click', () => load(true));
      tail.appendChild(box);
      return;
    }
    if (!slot.items.length) {
      if (texts.empty) tail.appendChild(createEmptyState(texts.empty));
      return;
    }
    if (!shownCount()) {
      tail.appendChild(createEmptyState(texts.blocked));
      return;
    }
    if (isDone()) {
      const end = document.createElement('div');
      end.className = 'list-end';
      end.textContent = typeof texts.done === 'function' ? texts.done() : texts.done || '';
      tail.appendChild(end);
      return;
    }
    const more = createLoadMore(texts.more || '加载更多');
    more.addEventListener('click', () => load(false));
    tail.appendChild(more);
  }

  async function load(reset) {
    // 追加不并发；重置要能打断在途请求，交给序号处理。
    if (slot.loading && !reset) return;
    const token = ++loadToken;
    slot.error = '';
    if (reset) {
      slot.items = [];
      slot.page = 0;
      slot.done = false;
      grid = null;
      showSkeleton();
      onReset?.();
    }
    slot.loading = true;
    renderTail();
    const nextPage = slot.page + 1;
    try {
      const items = await fetchPage(nextPage);
      if (token !== loadToken || isStale?.()) return;
      const seen = new Set(slot.items.map((room) => room.room_id));
      const name = platform();
      const fresh = items
        .filter((room) => !seen.has(room.room_id))
        .map((room) => ({ ...room, platform: name }));
      appendRooms(fresh);
      dropSkeleton();
      slot.items.push(...fresh);
      slot.page = nextPage;
      slot.done = doneWhen({ fresh, nextPage });
      onLoaded?.();
    } catch (error) {
      if (token !== loadToken) return;
      slot.error = formatError(error);
    } finally {
      // 先复位 loading 再画页脚：renderTail 用 loading 决定显示转圈还是按钮，顺序反了页脚会停在加载中。
      if (token === loadToken) {
        slot.loading = false;
        // 没有正片可交（失败或空列表）时不能让骨架一直盖着，错误与空态要露出来。
        if (!slot.items.length) dropSkeleton();
        renderTail();
      }
    }
  }

  // 缓存页可能在上次加载中被切走，计数已经推进过，这里复位成首屏状态。
  if (!slot.items.length && !slot.loading) {
    slot.page = 0;
    slot.done = false;
  }
  if (slot.items.length) {
    // 缓存页恢复：卡片早就入场过，不再播淡入。
    appendRooms(slot.items, false);
    renderTail();
  } else {
    // 无数据时只铺占位：页脚等首次 load 再画，否则会同时出现「空列表」与骨架屏。
    showSkeleton();
  }

  return { load, renderTail };
}
