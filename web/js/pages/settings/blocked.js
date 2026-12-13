// 我的 → 数据 → 屏蔽设置：列出被屏蔽的主播，支持单个解除与全部解除。
import {
  PLATFORM_META,
  avatarHtml,
  bindImageFallback,
  buttonHtml,
  confirmDialog,
  createEmptyState,
  escapeHtml,
  icon,
  showToast,
  appendSection,
} from './shared.js';
import { clearBlocked, loadBlocked, removeBlocked } from '../../cards/blocked.js';
import { dayKey } from '../../data/store/index.js';

export function paintBlocked(content, ctx) {
  const repaint = () => {
    content.innerHTML = '';
    paintBlocked(content, ctx);
  };
  const list = loadBlocked();

  const intro = document.createElement('div');
  intro.className = 'tool-card';
  intro.innerHTML = `
    <p>被屏蔽的主播不会出现在主页与分区直播；搜索仍能找到他们，关注页与观看记录也不受影响。</p>
    <div class="pill-note">${icon('info', 16)}<div>在主页或分区直播的卡片右上角点屏蔽图标即可加入。这份列表只存本机，随备份与同步包一起走。</div></div>`;
  appendSection(content, '屏蔽规则', intro);

  if (!list.length) {
    appendSection(content, '已屏蔽的主播', createEmptyState({
      iconName: 'ban',
      title: '还没有屏蔽的主播',
      text: '在主页或分区直播的卡片右上角点一下屏蔽图标，不想再看到的主播就不会出现在这些列表里。',
      actionLabel: '去首页看看',
      onAction: () => ctx.go('home'),
    }));
    return;
  }

  const group = document.createElement('div');
  group.className = 'settings-group';
  for (const item of list) {
    const name = item.name || '未知主播';
    const platform = PLATFORM_META[item.platform]?.name || item.platform;
    // 屏蔽时间只精确到日：这里看的是「什么时候拉黑的」，不需要时分秒。
    const date = item.blockedAt ? dayKey(item.blockedAt) : '';
    const row = document.createElement('div');
    row.className = 'setting-row';
    row.innerHTML = `
      <span class="row-avatar">${avatarHtml(name, item.avatar || item.cover, 32)}</span>
      <div class="setting-info"><div class="setting-title">${escapeHtml(name)}</div><div class="setting-desc">${escapeHtml(platform)}${date ? ` · 屏蔽于 ${date}` : ''}</div></div>
      ${buttonHtml({ label: '解除屏蔽', variant: 'ghost', small: true })}`;
    row.querySelector('button').addEventListener('click', () => {
      removeBlocked(item.key);
      showToast(`已解除对「${name}」的屏蔽`, 'success');
      repaint();
    });
    group.appendChild(row);
  }
  appendSection(content, `已屏蔽的主播（${list.length} 位）`, group);
  bindImageFallback(content);

  const footer = document.createElement('div');
  footer.className = 'settings-group';
  footer.innerHTML = `
    <div class="setting-row">
      <span class="row-icon">${icon('ban', 20)}</span>
      <div class="setting-info"><div class="setting-title">解除全部屏蔽</div><div class="setting-desc">清空这份列表，被屏蔽的主播会重新出现在主页与分区直播。</div></div>
      ${buttonHtml({ label: '全部解除', variant: 'ghost', small: true, danger: true })}
    </div>`;
  footer.querySelector('button').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '解除全部屏蔽',
      text: `共 ${list.length} 位主播会重新出现在主页与分区直播，确定吗？`,
      okLabel: '全部解除',
      danger: true,
    });
    if (!ok) return;
    clearBlocked();
    repaint();
    showToast('已解除全部屏蔽', 'success');
  });
  appendSection(content, '批量操作', footer);
}
