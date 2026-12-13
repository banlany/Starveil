// 列表卡片：直播卡片、卡片网格、平台标识与空态。

import { coverImage, formatOnline } from '../../data/api/index.js';
import { toggleBlock } from '../../cards/blocked.js';
import { deferCovers } from '../../data/image-cache.js';
import { motionDelay } from '../../core/motion.js';
import { icon, PLATFORM_META, platformIconHtml } from '../icons.js';
import { buttonHtml } from './button.js';
import { confirmDialog } from './overlay.js';
import { showToast } from './feedback.js';
import { avatarHtml, bindImageFallback } from './media.js';
import { escapeHtml } from './text.js';

/// 平台标识：列表混合了多个平台时，说明这条结果来自哪个平台。
export function platformChipHtml(platform) {
  const meta = PLATFORM_META[platform];
  if (!meta) return '';
  return `<span class="platform-chip">${escapeHtml(meta.short)}</span>`;
}

export function createRoomCard(room, options = {}) {
  const card = document.createElement('article');
  card.className = 'room-card';
  card.tabIndex = 0;
  card.setAttribute('role', 'link');
  const platform = room.platform || options.platform || 'bilibili';
  const cover = coverImage(room.cover, platform);
  const title = room.title || '未命名直播间';
  // 全平台搜索时，封面左上角的平台徽标带上简称，说明这条结果来自哪个平台。
  const badgeText = options.showPlatform ? PLATFORM_META[platform]?.short || '' : '';
  card.innerHTML = `
    <div class="cover${cover ? '' : ' cover-broken'}">
      ${cover ? `<img class="cover-img" data-src="${escapeHtml(cover)}" alt="" decoding="async" referrerpolicy="no-referrer" data-fallback />` : ''}
      <div class="cover-fallback"><span>${escapeHtml(title.slice(0, 18))}</span></div>
      <div class="cover-top">
        <span class="live-badge${badgeText ? ' with-platform' : ''}" title="${room.live === false ? '未开播' : '直播中'}">${platformIconHtml(platform, 17)}${badgeText ? `<span class="badge-text">${escapeHtml(badgeText)}</span>` : ''}</span>
        ${options.block ? `<button class="cover-block" type="button" title="屏蔽主播" aria-label="屏蔽主播">${icon('ban', 15)}</button>` : ''}
      </div>
    </div>
    <h3 class="room-title" title="${escapeHtml(title)}">${escapeHtml(title)}</h3>
    <div class="room-meta">
      ${avatarHtml(room.user_name, room.avatar, 18, 'avatar-mini')}
      <span class="room-user">${escapeHtml(room.user_name || '未知主播')}</span>
      <span class="room-online">${icon('flame', 12)}${formatOnline(room.online)}</span>
    </div>`;
  bindImageFallback(card);
  deferCovers(card);
  const open = () => options.onOpen?.(room);
  card.addEventListener('click', open);
  card.addEventListener('keydown', (event) => {
    // 卡片里的按钮自己处理回车/空格，别在冒泡到这里时又开一次直播间。
    if (event.target !== card) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  });
  if (options.block) {
    card.querySelector('.cover-block')?.addEventListener('click', async (event) => {
      event.stopPropagation();
      const label = room.user_name || room.title || '这个主播';
      // 屏蔽会让人从主页和分区直播里彻底消失，误触代价比取关高，先问一句。
      const ok = await confirmDialog({
        title: '屏蔽主播',
        text: `屏蔽后「${label}」不再出现在主页与分区直播，搜索里仍能找到。之后可以在 我的 → 数据 → 屏蔽设置 里解除。`,
        okLabel: '屏蔽',
        danger: true,
      });
      if (!ok) return;
      const blocked = toggleBlock({ ...room, platform });
      if (!blocked) {
        showToast(`已解除对「${label}」的屏蔽`, 'success');
        return;
      }
      showToast(`已屏蔽「${label}」，可在 我的 → 数据 → 屏蔽设置 里解除`, 'success');
      // 卡片当场退场：留着一张刚被屏蔽的卡，看起来像没生效。
      card.classList.add('card-leave');
      const exit = motionDelay(180);
      if (exit) setTimeout(() => card.remove(), exit);
      else card.remove();
    });
  }
  return card;
}

export function createRoomGrid(rooms, options = {}) {
  const grid = document.createElement('div');
  grid.className = `room-grid ${options.className || ''}`.trim();
  for (const room of rooms) {
    grid.appendChild(createRoomCard(room, options));
  }
  return grid;
}

export function createEmptyState({ iconName = 'spark', title, text, actionLabel, onAction, compact = false }) {
  const box = document.createElement('div');
  box.className = `empty-state${compact ? ' compact' : ''}`;
  box.innerHTML = `
    <div class="empty-icon">${icon(iconName, compact ? 26 : 38)}</div>
    <h3>${escapeHtml(title)}</h3>
    ${text ? `<p>${escapeHtml(text)}</p>` : ''}
    ${actionLabel ? buttonHtml({ label: actionLabel, variant: 'primary', nav: true, className: 'empty-action' }) : ''}`;
  box.querySelector('.empty-action')?.addEventListener('click', onAction);
  return box;
}
