// 我的 → 数据 → 屏蔽设置：屏蔽主播与屏蔽分区两个并列视图，支持单个解除与全部解除。
import {
  PLATFORM_META,
  buttonHtml,
  confirmDialog,
  createEmptyState,
  escapeHtml,
  icon,
  showToast,
  appendSection,
} from './shared.js';
import { createSegGroup } from '../../ui/controls/index.js';
import {
  clearBlocked,
  clearBlockedAreas,
  loadBlocked,
  loadBlockedAreas,
  removeBlocked,
  removeBlockedArea,
} from '../../cards/blocked.js';
import { dayKey } from '../../data/store/index.js';

export function paintBlocked(content, ctx) {
  let view = 'anchors';
  const toolbar = document.createElement('div');
  toolbar.className = 'settings-view-toolbar';
  const pane = document.createElement('div');
  pane.className = 'settings-view-pane';
  content.replaceChildren(toolbar, pane);

  function paint() {
    toolbar.replaceChildren(
      createSegGroup({
        label: '屏蔽视图',
        active: view,
        items: [
          { value: 'anchors', label: '屏蔽主播' },
          { value: 'areas', label: '屏蔽分区' },
        ],
        onPick: (next) => {
          if (next === view) return;
          view = next;
          paint();
        },
      })
    );
    pane.replaceChildren();
    paintIntro();
    if (view === 'anchors') paintAnchors();
    else paintAreas();
  }

  function paintIntro() {
    const intro = document.createElement('div');
    intro.className = 'tool-card';
    intro.innerHTML = `
      <p>被屏蔽的主播与分区不会出现在主页与分区直播；搜索仍能找到，关注页与观看记录也不受影响。</p>
      <div class="pill-note">${icon('info', 16)}<div>主播在主页或分区直播的卡片右上角点屏蔽图标，分区在分区直播顶栏点屏蔽按钮。这份名单只存本机，随备份与同步包一起走。</div></div>`;
    appendSection(pane, '屏蔽规则', intro);
  }

  function paintAnchors() {
    const list = loadBlocked();
    if (!list.length) {
      appendSection(pane, '已屏蔽的主播', createEmptyState({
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
        <span class="row-icon">${icon('ban', 20)}</span>
        <div class="setting-info"><div class="setting-title">${escapeHtml(name)}</div><div class="setting-desc">${escapeHtml(platform)}${date ? ` · 屏蔽于 ${date}` : ''}</div></div>
        ${buttonHtml({ label: '解除屏蔽', variant: 'ghost', small: true })}`;
      row.querySelector('button').addEventListener('click', () => {
        removeBlocked(item.key);
        showToast(`已解除对「${name}」的屏蔽`, 'success');
        paint();
      });
      group.appendChild(row);
    }
    appendSection(pane, `已屏蔽的主播（${list.length} 位）`, group);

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
      paint();
      showToast('已解除全部屏蔽', 'success');
    });
    appendSection(pane, '批量操作', footer);
  }

  function paintAreas() {
    const list = loadBlockedAreas();
    if (!list.length) {
      appendSection(pane, '已屏蔽的分区', createEmptyState({
        iconName: 'ban',
        title: '还没有屏蔽的分区',
        text: '打开任意分区直播，在顶栏点屏蔽按钮，这个分区就不会再出现在主页与分区直播。',
        actionLabel: '去首页看看',
        onAction: () => ctx.go('home'),
      }));
      return;
    }

    const group = document.createElement('div');
    group.className = 'settings-group';
    for (const item of list) {
      const area = item.area || '未知分区';
      const platform = PLATFORM_META[item.platform]?.name || item.platform;
      const date = item.blockedAt ? dayKey(item.blockedAt) : '';
      const row = document.createElement('div');
      row.className = 'setting-row';
      row.innerHTML = `
        <span class="row-icon">${icon('ban', 20)}</span>
        <div class="setting-info"><div class="setting-title">${escapeHtml(area)}</div><div class="setting-desc">${escapeHtml(platform)}${date ? ` · 屏蔽于 ${date}` : ''}</div></div>
        ${buttonHtml({ label: '解除屏蔽', variant: 'ghost', small: true })}`;
      row.querySelector('button').addEventListener('click', () => {
        removeBlockedArea(item.key);
        showToast(`已解除对「${area}」分区的屏蔽`, 'success');
        paint();
      });
      group.appendChild(row);
    }
    appendSection(pane, `已屏蔽的分区（${list.length} 个）`, group);

    const footer = document.createElement('div');
    footer.className = 'settings-group';
    footer.innerHTML = `
      <div class="setting-row">
        <span class="row-icon">${icon('ban', 20)}</span>
        <div class="setting-info"><div class="setting-title">解除全部分区屏蔽</div><div class="setting-desc">清空这份列表，被屏蔽的分区会重新出现在主页与分区直播。</div></div>
        ${buttonHtml({ label: '全部解除', variant: 'ghost', small: true, danger: true })}
      </div>`;
    footer.querySelector('button').addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: '解除全部分区屏蔽',
        text: `共 ${list.length} 个分区会重新出现在主页与分区直播，确定吗？`,
        okLabel: '全部解除',
        danger: true,
      });
      if (!ok) return;
      clearBlockedAreas();
      paint();
      showToast('已解除全部分区屏蔽', 'success');
    });
    appendSection(pane, '批量操作', footer);
  }

  paint();
}
