// 直播间结果：单平台搜索的请求、计数提示、空态与结果网格。
import { api } from '../../data/api/index.js';
import { state } from '../../data/store/index.js';
import { PLATFORM_META } from '../../ui/icons.js';
import { createEmptyState, createRoomGrid, escapeHtml } from '../../ui/components/index.js';
import { fitSkeletons, skeletonGrid } from '../../ui/skeleton.js';
import { paintSearchFailure, paintSearchHint, showLoadingAfter } from './shared.js';

/// 单平台直播间搜索：请求期间保留旧结果，超过等待时间才铺骨架。
/// `view` 是页面入口给的共用上下文（结果容器、存活判定、进房与重试）。
export async function runRoomSearch(view, { platform, keyword, seq }) {
  const cancelLoading = showLoadingAfter(view.body, () => {
    if (!view.isAlive(seq)) return;
    const skeleton = skeletonGrid(10);
    view.body.replaceChildren(skeleton);
    fitSkeletons(skeleton);
  });
  try {
    const results = await api.search(platform, keyword);
    if (!view.isAlive(seq)) return;
    state.search.results = results;
    paintSearchHint(
      view.body,
      `在 <strong>${escapeHtml(PLATFORM_META[platform]?.name || platform)}</strong> 搜索 <strong>${escapeHtml(keyword)}</strong> · 共 ${results.length} 个结果`
    );
    if (!results.length) {
      view.body.appendChild(
        createEmptyState({
          iconName: 'search',
          title: '没有找到相关直播',
          text: '试试更短的关键词，或者切换平台搜索。',
          compact: true,
        })
      );
      return;
    }
    view.body.appendChild(
      createRoomGrid(results, { platform, onOpen: (item) => view.openRoom(item.platform || platform, item.room_id) })
    );
  } catch (error) {
    if (!view.isAlive(seq)) return;
    paintSearchFailure(view.body, '搜索失败', error, () => view.rerun(keyword));
  } finally {
    cancelLoading();
  }
}
