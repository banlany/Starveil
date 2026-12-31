// 关注页列表：网格与列表两种排布、卡片挂载、加载更多与空态。
import { followStatusOf, followTagsOf, removeFollow, state, updateFollow } from '../../data/store/index.js';
import { bindImageFallback, confirmDialog, createEmptyState, createLoadMore, showToast } from '../../ui/components/index.js';
import { followSorter } from '../../cards/follow-sort.js';
import { followCard } from './card.js';

/// 建列表渲染器：按当前筛选与分页把关注画进 body。
/// 骨架由页面入口持有，这里只在挂载时把它垫在正片下面，画完再交给入口淡出。
export function createFollowList({
  body,
  getFollows,
  getSkeletonVeil,
  dropSkeleton,
  onCount,
  onReload,
  onClearSearch,
  onOpenRoom,
  onGoHome,
  avatarSize = 44,
}) {
  // 分页：首屏只画「关注每页数量」那么多，滚到底或点按钮再续。
  let shownCount = 0;
  // 重画或输入连续触发时只采纳最后一次排序结果。
  let renderSerial = 0;

  function filtered(sortFollows) {
    const keyword = String(state.followFilter.keyword || '').trim().toLowerCase();
    return sortFollows(getFollows().filter((item) => {
      const pickedTags = state.followFilter.tags;
      if (pickedTags.length && !pickedTags.some((tag) => followTagsOf(item).includes(tag))) return false;
      const pickedPlatforms = state.followFilter.platforms;
      if (pickedPlatforms.length && !pickedPlatforms.includes(item.platform)) return false;
      const status = followStatusOf(item);
      if (state.followFilter.status !== 'all' && state.followFilter.status !== status) return false;
      // 搜索走同一条筛选链，计数与最终结果一致。
      if (keyword) {
        const haystack = `${item.user_name || ''} ${item.title || ''} ${item.room_id || ''}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    }));
  }

  function pageSize() {
    return Math.max(20, Number(state.settings.follow?.pageSize) || 200);
  }

  async function renderCards(reset = true) {
    const serial = ++renderSerial;
    const sortFollows = await followSorter();
    if (serial !== renderSerial) return;
    const list = filtered(sortFollows);
    if (reset || !shownCount) shownCount = pageSize();
    onCount(list);
    // 骨架还盖着时，正片垫在它下面，等这一帧画完再淡出骨架。
    const skeletonVeil = getSkeletonVeil();
    const mount = (...nodes) => body.replaceChildren(...nodes, ...(skeletonVeil ? [skeletonVeil] : []));
    if (!getFollows().length) {
      mount(
        createEmptyState({
          iconName: 'follow',
          title: '还没有关注的主播',
          text: '进入任意直播间，点一下关注；关注的主播会出现在这里，支持按平台和标签整理。',
          actionLabel: '去首页发现主播',
          onAction: onGoHome,
        })
      );
      dropSkeleton();
      return;
    }
    if (!list.length) {
      // 搜索没命中要说清楚是「没搜到」，而不是笼统的「没符合条件」。
      const keyword = String(state.followFilter.keyword || '').trim();
      mount(
        keyword
          ? createEmptyState({
              iconName: 'search',
              title: '没有找到匹配的主播',
              text: `关注列表里没有包含「${keyword}」的主播，换个关键词试试，或清除搜索条件查看全部。`,
              actionLabel: '清除搜索条件',
              onAction: onClearSearch,
              compact: true,
            })
          : createEmptyState({
              iconName: 'filter',
              title: '没有符合条件的主播',
              text: '换一个标签或筛选条件试试。',
              compact: true,
            })
      );
      dropSkeleton();
      return;
    }
    const grid = document.createElement('div');
    const gridMode = state.followView === 'grid';
    grid.className = gridMode ? 'follow-grid' : 'follow-list-view';
    for (const item of list.slice(0, shownCount)) {
      const card = followCard(item, {
        gridMode,
        avatar: avatarSize,
        onOpen: () => onOpenRoom(item.platform, item.room_id),
        onStar: (starred) => {
          updateFollow(item.platform, item.room_id, { starred });
          onReload();
          showToast(starred ? `已把「${item.user_name}」设为特别关注` : '已取消特别关注', 'success');
        },
        onRemove: async () => {
          const ok = await confirmDialog({
            title: '取消关注',
            text: `确定不再关注「${item.user_name}」吗？`,
            okLabel: '取消关注',
            danger: true,
          });
          if (!ok) return;
          removeFollow(item.platform, item.room_id);
          onReload();
          showToast('已取消关注');
        },
        onReload,
      });
      grid.appendChild(card);
    }
    mount(grid);
    bindImageFallback(grid);
    if (shownCount < list.length) {
      const more = createLoadMore(`加载更多（还有 ${list.length - shownCount} 位）`);
      more.addEventListener('click', showMore);
      if (skeletonVeil) body.insertBefore(more, skeletonVeil);
      else body.appendChild(more);
    }
    dropSkeleton();
  }

  async function showMore() {
    const sortFollows = await followSorter();
    const total = filtered(sortFollows).length;
    if (shownCount >= total) return;
    shownCount += pageSize();
    renderCards(false);
  }

  return { renderCards, showMore };
}
