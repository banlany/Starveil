// 关注卡片：卡片模式与列表模式同一棵结构，只有头像尺寸与状态点的位置不同。
import { avatarHtml, escapeHtml } from '../../ui/components/index.js';
import { icon, PLATFORM_META } from '../../ui/icons.js';
import { followStatusOf, followTagsOf } from '../../data/store/index.js';
import { bindFollowCardMenu } from './card-menu.js';

/// 卡片上的标签：最多显示三个，其余合并成 +N。
export function followTagsText(item) {
  const list = followTagsOf(item);
  if (!list.length) return '';
  const shown = list.slice(0, 3).join(' · ');
  return list.length > 3 ? `${shown} +${list.length - 3}` : shown;
}

/// 一张关注卡片。`onOpen` 点开直播间，`onStar` 切特别关注，`onRemove` 取消关注，`onReload` 刷新列表。
export function followCard(item, { gridMode = true, avatar = 44, onOpen, onStar, onRemove, onReload } = {}) {
  const card = document.createElement('article');
  card.className = 'follow-card';
  card.tabIndex = 0;
  const tagLabel = followTagsText(item);
  const status = followStatusOf(item);
  const statusText = status === 'live' ? '直播中' : status === 'offline' ? '未开播' : '未确认';
  const statusCls = `follow-status${status === 'live' ? ' live' : status === 'unknown' ? ' unknown' : ''}`;
  // 卡片模式的状态点放在名字前，列表模式仍带文字留在名字下面一行。
  card.innerHTML = `
    ${avatarHtml(item.user_name, item.avatar || item.cover, gridMode ? avatar : 44)}
    <div class="follow-text">
      <div class="follow-name">${
        gridMode ? `<span class="${statusCls}" title="${statusText}" aria-label="${statusText}"></span>` : ''
      }${escapeHtml(item.user_name || '未知主播')}</div>
      <div class="follow-meta">
        ${gridMode ? '' : `<span class="${statusCls}">${statusText}</span>`}
        <span class="follow-plat">${escapeHtml(PLATFORM_META[item.platform]?.short || item.platform)}</span>
        ${tagLabel ? `<span class="follow-tags">${escapeHtml(tagLabel)}</span>` : ''}
      </div>
    </div>
    <div class="follow-actions">
      <button class="star-btn${item.starred ? ' active' : ''}" title="${item.starred ? '取消特别关注' : '设为特别关注'}" aria-pressed="${Boolean(item.starred)}">${icon('star', 16)}</button>
      <button class="remove-btn" title="取消关注">${icon('userMinus', 16)}</button>
    </div>`;
  card.addEventListener('click', () => onOpen?.());
  card.addEventListener('keydown', (event) => {
    if (event.target !== card) return;
    if (event.key === 'Enter') onOpen?.();
  });
  card.querySelector('.star-btn').addEventListener('click', (event) => {
    event.stopPropagation();
    onStar?.(!item.starred);
  });
  card.querySelector('.remove-btn').addEventListener('click', (event) => {
    event.stopPropagation();
    onRemove?.();
  });
  bindFollowCardMenu(card, item, { onOpen, onStar, onRemove, onReload });
  return card;
}
