// 多选筛选面板：触发器里按可用宽度排已选标记，放不下的收成「+N」。
import { escapeHtml } from '../components/index.js';
import { icon } from '../icons.js';
import { asList } from './list.js';

/// 点开是分组复选面板，一组一段、两列网格，改动即时回调，点外部或 Esc 收起。
/// groups 为 [{ key, label, items: [{ value, label }], selected: string[] }]，
/// `value: 'all'` 是「全部」，点它清空该组。
export function filterPanel({ groups = [], onChange, placeholder = '全部', label = '筛选', className = '' }) {
  const bar = document.createElement('div');
  bar.className = `filter-bar${className ? ` ${className}` : ''}`;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'filter-trigger';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  if (label) trigger.setAttribute('aria-label', label);
  trigger.innerHTML = `<span class="filter-tokens"></span>${icon('chevronDown', 14)}`;
  const tokensBox = trigger.querySelector('.filter-tokens');
  const more = document.createElement('span');
  more.className = 'filter-token filter-token-more';
  more.hidden = true;
  bar.appendChild(trigger);

  let data = normalize(groups);
  let panel = null;
  // 正在播退场动画的节点：这段时间里重开要先把旧的摘掉。
  let closingNode = null;
  let closeTimer = 0;

  function normalize(list) {
    return list.map((group) => ({
      key: String(group.key),
      label: group.label || '',
      items: (group.items || []).map((item) => ({ value: String(item.value), label: item.label })),
      selected: new Set(asList(group.selected).map(String)),
    }));
  }

  /// 已选项按分组与条目顺序排出，顺带丢掉条目已被删掉的残值。
  function picked() {
    const out = [];
    for (const group of data) {
      group.selected = new Set([...group.selected].filter((value) => group.items.some((item) => item.value === value)));
      for (const item of group.items) {
        if (item.value !== 'all' && group.selected.has(item.value)) out.push({ group, item });
      }
    }
    return out;
  }

  function snapshot() {
    const out = {};
    for (const group of data) out[group.key] = [...group.selected];
    return out;
  }

  function paintTokens() {
    const list = picked();
    tokensBox.replaceChildren();
    if (!list.length) {
      const empty = document.createElement('span');
      empty.className = 'filter-placeholder';
      empty.textContent = placeholder;
      tokensBox.appendChild(empty);
      return;
    }
    for (const { item } of list) {
      const token = document.createElement('span');
      token.className = 'filter-token';
      token.innerHTML = `<span class="filter-token-text">${escapeHtml(item.label)}</span>`;
      tokensBox.appendChild(token);
    }
    tokensBox.appendChild(more);
    more.hidden = true;
  }

  /// 按触发器的实际宽度逐枚累加，放不下的藏起来并折算成「+N」。
  function fit() {
    const tokens = [...tokensBox.querySelectorAll('.filter-token:not(.filter-token-more)')];
    if (!tokens.length) return;
    for (const token of tokens) token.style.display = '';
    more.hidden = true;
    const avail = tokensBox.clientWidth;
    if (!avail) return;
    const gap = parseFloat(getComputedStyle(tokensBox).columnGap) || 0;
    let used = 0;
    let count = tokens.length;
    for (let i = 0; i < tokens.length; i += 1) {
      const next = used + (i ? gap : 0) + tokens[i].offsetWidth;
      if (next > avail) {
        count = i;
        break;
      }
      used = next;
    }
    if (count >= tokens.length) return;
    more.hidden = false;
    const moreWidth = more.offsetWidth;
    while (count > 0 && used + gap + moreWidth > avail) {
      count -= 1;
      used -= tokens[count].offsetWidth + gap;
    }
    for (let i = count; i < tokens.length; i += 1) tokens[i].style.display = 'none';
    more.textContent = `+${tokens.length - count}`;
  }

  function buildBody() {
    const body = document.createElement('div');
    body.className = 'filter-panel-body';

    data.forEach((group, index) => {
      if (index) {
        const sep = document.createElement('div');
        sep.className = 'filter-sep';
        body.appendChild(sep);
      }
      const section = document.createElement('div');
      section.className = 'filter-group';
      const title = document.createElement('div');
      title.className = 'filter-group-title';
      title.textContent = group.label;
      const grid = document.createElement('div');
      grid.className = 'filter-group-items';
      const entries = [{ value: 'all', label: '全部' }, ...group.items.filter((item) => item.value !== 'all')];
      for (const item of entries) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'filter-item';
        button.dataset.group = group.key;
        button.dataset.value = item.value;
        button.innerHTML = `<span class="filter-check"></span><span class="filter-item-label">${escapeHtml(item.label)}</span>`;
        button.addEventListener('click', () => {
          // 按分组键重新取：update() 会整体换掉 data，闭包里的旧对象不再生效。
          const live = data.find((entry) => entry.key === group.key);
          if (!live) return;
          if (item.value === 'all') live.selected.clear();
          else if (live.selected.has(item.value)) live.selected.delete(item.value);
          else live.selected.add(item.value);
          refreshPanel();
          paintTokens();
          fit();
          onChange?.(snapshot());
        });
        grid.appendChild(button);
      }
      section.append(title, grid);
      body.appendChild(section);
    });
    return body;
  }

  function buildPanel() {
    const node = document.createElement('div');
    node.className = 'filter-panel';
    node.setAttribute('role', 'dialog');
    node.appendChild(buildBody());

    const foot = document.createElement('div');
    foot.className = 'filter-foot';
    foot.innerHTML = '<span class="filter-count"></span><span style="flex:1"></span><button type="button" class="filter-link" data-act="clear">清空</button><button type="button" class="filter-done" data-act="done">完成</button>';
    foot.querySelector('[data-act="clear"]').addEventListener('click', () => {
      for (const group of data) group.selected.clear();
      refreshPanel();
      paintTokens();
      fit();
      onChange?.(snapshot());
    });
    foot.querySelector('[data-act="done"]').addEventListener('click', () => close());
    node.appendChild(foot);
    return node;
  }

  function refreshPanel() {
    if (!panel) return;
    const list = picked();
    panel.querySelector('.filter-count').textContent = `已选 ${list.length} 项`;
    // 一次查询 + 只改状态翻过的按钮：勾一项不必重写整块面板。
    for (const button of panel.querySelectorAll('.filter-item')) {
      const group = data.find((entry) => entry.key === button.dataset.group);
      if (!group) continue;
      const value = button.dataset.value;
      const on = value === 'all' ? group.selected.size === 0 : group.selected.has(value);
      if (button.classList.contains('on') === on) continue;
      button.classList.toggle('on', on);
      button.querySelector('.filter-check').innerHTML = on ? icon('check', 11) : '';
    }
  }

  function place() {
    if (!panel) return;
    // 触发器已经离开文档（换页或重画整块内容），面板跟着收起。
    if (!trigger.isConnected) {
      close();
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    // 宽度由内容决定，只保证不超出视口。
    const width = panel.getBoundingClientRect().width;
    panel.style.left = `${Math.max(12, Math.min(rect.left, vw - width - 12))}px`;
    panel.style.top = `${rect.bottom + 6}px`;
    panel.style.maxHeight = `${Math.max(200, vh - rect.bottom - 24)}px`;
  }

  function onOutside(event) {
    if (panel?.contains(event.target) || trigger.contains(event.target)) return;
    close();
  }

  function onKey(event) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    close();
  }

  function onScroll(event) {
    if (panel?.contains(event.target)) return;
    close();
  }

  function open() {
    if (panel) return;
    if (closingNode) {
      clearTimeout(closeTimer);
      closingNode.remove();
      closingNode = null;
    }
    panel = buildPanel();
    document.body.appendChild(panel);
    refreshPanel();
    place();
    trigger.setAttribute('aria-expanded', 'true');
    bar.classList.add('open');
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
  }

  function close() {
    if (!panel) return;
    const node = panel;
    panel = null;
    trigger.setAttribute('aria-expanded', 'false');
    bar.classList.remove('open');
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', onScroll, true);
    // 退场与浮层菜单同一条动画，动画走完再摘掉节点。
    node.classList.add('closing');
    closingNode = node;
    const wait = (parseFloat(getComputedStyle(node).animationDuration) || 0) * 1000 + 20;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      node.remove();
      if (closingNode === node) closingNode = null;
    }, wait);
  }

  trigger.addEventListener('click', () => (panel ? close() : open()));

  paintTokens();
  requestAnimationFrame(() => {
    fit();
  });
  const observer =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          // 触发器被摘掉（换页、整块重画），面板不能留在屏幕上。
          if (!trigger.isConnected) {
            close();
            return;
          }
          fit();
        })
      : null;
  observer?.observe(trigger);
  document.fonts?.ready.then(fit).catch(() => {});

  bar.update = (next) => {
    data = normalize(next);
    paintTokens();
    fit();
    if (!panel) return;
    // 条目可能变了，就地换掉面板内容，不关不闪。
    panel.querySelector('.filter-panel-body').replaceWith(buildBody());
    refreshPanel();
    place();
  };
  bar.setValue = (map) => {
    for (const group of data) group.selected = new Set(asList(map?.[group.key]).map(String));
    paintTokens();
    fit();
    refreshPanel();
  };
  bar.value = () => snapshot();
  bar.close = close;
  return bar;
}
