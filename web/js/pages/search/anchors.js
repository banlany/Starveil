// 主播结果：搜索请求、直播状态与主播卡片网格。
import { api } from '../../data/api/index.js';
import { state } from '../../data/store/index.js';
import { icon, PLATFORM_META } from '../../ui/icons.js';
import { avatarHtml, bindImageFallback, createEmptyState, createSpinner, escapeHtml, platformChipHtml } from '../../ui/components/index.js';
import { paintSearchFailure, paintSearchHint, showLoadingAfter } from './shared.js';

/// 主播卡片网格；`platform` 用于接口没带平台时的兜底，`onOpen` 进直播间。
export function anchorGrid(anchors, { platform = '', onOpen } = {}) {
  const grid = document.createElement('div');
  grid.className = 'anchor-grid';
  for (const anchor of anchors) {
    const card = document.createElement('article');
    card.className = 'anchor-card';
    card.tabIndex = 0;
    card.innerHTML = `
        ${avatarHtml(anchor.user_name, anchor.avatar, 54)}
        <div class="anchor-body">
          <div class="anchor-name" title="${escapeHtml(anchor.user_name)}">${escapeHtml(anchor.user_name || '未知主播')}</div>
          <div class="anchor-meta">
            ${platform ? '' : platformChipHtml(anchor.platform)}
            <span class="follow-status${anchor.live ? ' live' : ''}">${anchor.live ? '直播中' : '未开播'}</span>
            <span>UID ${escapeHtml(anchor.uid || '-')}</span>
            <span>房间 ${escapeHtml(anchor.room_id)}</span>
          </div>
        </div>
        <span class="anchor-enter">进入 ${icon('chevron', 15)}</span>`;
    const enter = () => onOpen(anchor.platform || platform, anchor.room_id);
    card.addEventListener('click', enter);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') enter();
    });
    grid.appendChild(card);
  }
  bindImageFallback(grid);
  return grid;
}

/// 单平台主播搜索：请求期间保留旧结果，超过等待时间才转菊花。
/// 平台口径与页面 tabs 一致，取当前平台 `state.platform`。
export async function runAnchorSearch(view, { keyword, seq }) {
  const platform = state.platform;
  const cancelLoading = showLoadingAfter(view.body, () => {
    if (!view.isAlive(seq)) return;
    view.body.replaceChildren(createSpinner('正在搜索主播…'));
  });
  try {
    const anchors = (await api.searchAnchors(platform, keyword)) || [];
    if (!view.isAlive(seq)) return;
    state.search.anchors = anchors;
    paintSearchHint(
      view.body,
      `在 <strong>${escapeHtml(PLATFORM_META[platform]?.name || platform)}</strong> 搜索主播 <strong>${escapeHtml(keyword)}</strong> · 共 ${anchors.length} 位`
    );
    if (!anchors.length) {
      view.body.appendChild(
        createEmptyState({
          iconName: 'users',
          title: '没有找到相关主播',
          text: '可以输入更完整的主播昵称，或直接输入主播 ID / 直播间号。',
          compact: true,
        })
      );
      return;
    }
    view.body.appendChild(anchorGrid(anchors, { platform, onOpen: view.openRoom }));
  } catch (error) {
    if (!view.isAlive(seq)) return;
    paintSearchFailure(view.body, '主播搜索失败', error, () => view.rerun(keyword));
  } finally {
    cancelLoading();
  }
}
