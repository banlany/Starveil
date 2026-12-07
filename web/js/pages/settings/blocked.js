// 我的 → 数据 → 屏蔽设置：列出被屏蔽的主播，支持单个解除与全部解除。
import {
  PLATFORM_META,
  avatarHtml,
  bindImageFallback,
  confirmDialog,
  emptyState,
  escapeHtml,
  icon,
  toast,
} from './shared.js';
import { clearBlocked, loadBlocked, removeBlocked } from '../../blocked.js';

/// 屏蔽时间只精确到日：这里用来看「什么时候拉黑的」，不需要时分秒。
function blockedDate(value) {
  const time = Number(value) || 0;
  if (!time) return '';
  const date = new Date(time);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function paintBlocked(content, ctx) {
  const repaint = () => {
    content.innerHTML = '';
    paintBlocked(content, ctx);
  };
  const list = loadBlocked();

  const intro = document.createElement('div');
  intro.className = 'tool-card';
  intro.innerHTML = `
    <h3>屏蔽主播</h3>
    <p>被屏蔽的主播不会出现在主页与分区直播；搜索仍能找到他们，关注页与观看记录也不受影响。</p>
    <div class="pill-note">${icon('info', 16)}<div>在主页或分区直播的卡片右上角点屏蔽图标即可加入。这份列表只存本机，随备份与同步包一起走。</div></div>`;
  content.appendChild(intro);

  if (!list.length) {
    content.appendChild(
      emptyState({
        iconName: 'ban',
        title: '还没有屏蔽的主播',
        text: '在主页或分区直播的卡片右上角点一下屏蔽图标，不想再看到的主播就不会出现在这些列表里。',
        actionLabel: '去首页看看',
        onAction: () => ctx.go('home'),
      })
    );
    return;
  }

  const hint = document.createElement('div');
  hint.className = 'search-hint';
  hint.innerHTML = `共 <strong>${list.length}</strong> 位主播被屏蔽`;
  content.appendChild(hint);

  for (const item of list) {
    const name = item.name || '未知主播';
    const platform = PLATFORM_META[item.platform]?.name || item.platform;
    const date = blockedDate(item.blockedAt);
    const row = document.createElement('div');
    row.className = 'settings-action-card';
    row.innerHTML = `
      <div class="action-icon" style="background:transparent">${avatarHtml(name, item.avatar || item.cover, 32)}</div>
      <div class="action-text"><h4>${escapeHtml(name)}</h4><p>${escapeHtml(platform)}${date ? ` · 屏蔽于 ${date}` : ''}</p></div>
      <button class="btn small ghost">解除屏蔽</button>`;
    row.querySelector('button').addEventListener('click', () => {
      removeBlocked(item.key);
      toast(`已解除对「${name}」的屏蔽`, 'success');
      repaint();
    });
    content.appendChild(row);
  }
  bindImageFallback(content);

  const footer = document.createElement('div');
  footer.className = 'settings-action-card danger';
  footer.innerHTML = `
    <div class="action-icon">${icon('ban', 20)}</div>
    <div class="action-text"><h4>解除全部屏蔽</h4><p>清空这份列表，被屏蔽的主播会重新出现在主页与分区直播。</p></div>
    <button class="btn small ghost">全部解除</button>`;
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
    toast('已解除全部屏蔽', 'success');
  });
  content.appendChild(footer);
}
