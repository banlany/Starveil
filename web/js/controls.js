// 统一控件：分段筛选组、筛选面板、步进输入与导航下划线。
import { debounce } from './debounce.js';
import { icon } from './icons.js';
import { escapeHtml, textSpanOf } from './ui.js';

/// 分段组：容器淡底描边，选中段用淡主题色滑块。
/// items 为 [{ value, label, count, icon }]；超出容器宽度时折叠为前若干段 + 「+N」，
/// 点开展开并列，再点收起。
/// 多选（`multi`）：`active` 传数组，点段切换选中，`value === 'all'` 清空其余。
/// 箭头（`arrow`）：折叠入口只画一支箭头，展开时朝上，收起时朝下。
// 展开状态放内存：同一组分段重绘后仍保持展开，不落盘。
const expandedGroups = new Set();

/// 多选初始值：数组原样用，单值当一项，「全部」与空值都落成空集。
function asList(value) {
  if (Array.isArray(value)) return value.filter((item) => item !== 'all');
  if (value === undefined || value === null || value === 'all') return [];
  return [value];
}

export function segGroup({
  items,
  active,
  onPick,
  label = '',
  small = false,
  className = '',
  multi = false,
  arrow = false,
}) {
  const bar = document.createElement('div');
  bar.className = `seg${small ? ' small' : ''}${className ? ` ${className}` : ''}`;
  bar.setAttribute('role', 'group');
  if (label) bar.setAttribute('aria-label', label);

  const groupKey = label || className || 'seg';
  let current = multi ? new Set(asList(active)) : active;
  let expanded = expandedGroups.has(groupKey);
  let timer = 0;
  // 首次挂载时父容器可能还没有宽度（页面正在插入或切换），此时重试几次。
  let retries = 0;

  function isOn(value) {
    return multi ? (value === 'all' ? current.size === 0 : current.has(value)) : value === current;
  }

  const buttons = items.map((item) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'seg-item';
    button.dataset.value = String(item.value);
    const count = item.count === undefined || item.count === null ? '' : `<span class="seg-count">${item.count}</span>`;
    button.innerHTML = `${item.icon || ''}<span>${escapeHtml(item.label)}</span>${count}`;
    button.addEventListener('click', () => {
      if (!multi) {
        if (current === item.value) return;
        current = item.value;
        paint();
        onPick?.(item.value);
        return;
      }
      if (item.value === 'all') {
        if (!current.size) return;
        current = new Set();
      } else if (current.has(item.value)) {
        current = new Set([...current].filter((value) => value !== item.value));
      } else {
        current = new Set([...current, item.value]);
      }
      paint();
      onPick?.([...current]);
    });
    return button;
  });

  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'seg-more';
  more.hidden = true;
  if (arrow) more.innerHTML = icon('chevronDown', 16);
  more.addEventListener('click', () => {
    expanded = !expanded;
    if (expanded) expandedGroups.add(groupKey);
    else expandedGroups.delete(groupKey);
    layout();
  });

  bar.append(...buttons, more);

  function paint() {
    for (const button of buttons) {
      const on = isOn(button.dataset.value);
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
    }
  }

  /// 可用宽度取父容器的：按自身宽度算会在隐藏段之后继续收窄，越折越少。
  function availableWidth() {
    const parent = bar.parentElement;
    if (!parent) return bar.clientWidth;
    const style = getComputedStyle(parent);
    let width = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (style.display.includes('flex')) {
      const gap = parseFloat(style.columnGap) || 0;
      for (const sibling of parent.children) {
        if (sibling === bar || sibling.hidden) continue;
        if (getComputedStyle(sibling).position === 'absolute') continue;
        width -= sibling.offsetWidth + gap;
      }
    }
    return Math.max(0, width);
  }

  /// 折叠只按容器的可用宽度算，不做 CSS 裁切：放不下的段直接不渲染。
  function layout() {
    if (expanded) {
      bar.classList.add('expanded');
      for (const button of buttons) button.hidden = false;
      more.hidden = false;
      if (!arrow) more.textContent = '收起';
      return;
    }
    bar.classList.remove('expanded');
    for (const button of buttons) button.hidden = false;
    more.hidden = true;
    const avail = availableWidth();
    if (!avail) {
      if (retries < 6) {
        retries += 1;
        clearTimeout(timer);
        timer = setTimeout(layout, 120);
      }
      return;
    }
    retries = 0;
    const gap = parseFloat(getComputedStyle(bar).columnGap) || 0;
    // 给末尾的折叠入口留出位置，再逐段累加。
    const reserve = (arrow ? 34 : 40) + gap;
    let used = 0;
    let fit = buttons.length;
    for (let i = 0; i < buttons.length; i += 1) {
      const width = buttons[i].offsetWidth;
      const next = used + (i ? gap : 0) + width;
      if (next > avail - reserve) {
        fit = i;
        break;
      }
      used = next;
    }
    if (fit >= buttons.length) return;
    for (let i = fit; i < buttons.length; i += 1) buttons[i].hidden = true;
    more.hidden = false;
    if (!arrow) more.textContent = `+${buttons.length - fit}`;
  }

  const relayout = debounce(layout, 60);

  paint();
  // 首帧之后才量得到宽度；字体加载完再算一次。
  requestAnimationFrame(layout);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(relayout) : null;
  if (observer) {
    observer.observe(bar);
    if (bar.parentElement) observer.observe(bar.parentElement);
  }
  document.fonts?.ready.then(relayout).catch(() => {});

  bar.setActive = (value) => {
    current = multi ? new Set(asList(value)) : value;
    paint();
  };
  bar.destroy = () => {
    clearTimeout(timer);
    relayout.cancel();
    observer?.disconnect();
  };
  return bar;
}

/// 多选筛选面板：触发器里按可用宽度排已选标记，放不下的收成「+N」；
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
    for (const group of data) {
      for (const button of panel.querySelectorAll('.filter-item')) {
        if (button.dataset.group !== group.key) continue;
        const value = button.dataset.value;
        const on = value === 'all' ? group.selected.size === 0 : group.selected.has(value);
        button.classList.toggle('on', on);
        button.querySelector('.filter-check').innerHTML = on ? icon('check', 11) : '';
      }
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

/// 导航条的下划线：以导航条为坐标系，可跨过固定在左侧的页签。
/// 顶栏与直播间聊天栏共用，place 定位、slide 按进度插值、refresh 重新测量。
export function createNavUnderline(bar) {
  const underline = bar?.querySelector('.tab-underline');
  if (!underline) return null;
  let ready = false;
  let sliding = false;

  const boxOf = (tab) => {
    const base = bar.getBoundingClientRect();
    const tabBox = tab.getBoundingClientRect();
    const text = textSpanOf(tab);
    return {
      left: tabBox.left - base.left + (text ? text.left : 0),
      width: text ? text.width : tabBox.width,
    };
  };

  /// ms 省略时用 CSS 里的滑动时长，0 表示立即定位。
  function apply(left, width, ms) {
    underline.style.transition = ms === 0 ? 'none' : ms ? `transform ${ms}ms var(--ease), width ${ms}ms var(--ease)` : '';
    underline.style.width = `${Math.max(0, width)}px`;
    underline.style.transform = `translateX(${left}px)`;
  }

  function place(tab, ms) {
    if (!tab || !bar.getBoundingClientRect().width) {
      apply(0, 0, 0);
      return;
    }
    const box = boxOf(tab);
    if (!ready) {
      apply(box.left, box.width, 0);
      // 首帧直接定位，别让色条从最左边滑进第一个标签。
      void underline.offsetWidth;
      underline.style.transition = '';
      ready = true;
      return;
    }
    apply(box.left, box.width, ms);
  }

  function slide(progress, from, to, ms) {
    if (!from || !to) return;
    sliding = true;
    const a = boxOf(from);
    const b = boxOf(to);
    apply(a.left + (b.left - a.left) * progress, a.width + (b.width - a.width) * progress, ms);
  }

  function release() {
    sliding = false;
    underline.style.transition = '';
  }

  /// 只交还滑动标记，保留正在进行的过渡；用于落定动画自己接管位置。
  function stop() {
    sliding = false;
  }

  function refresh() {
    if (sliding) return;
    place(bar.querySelector('.nav-tab.active'));
  }

  const onScroll = () => refresh();
  const relayout = debounce(refresh, 80);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(relayout) : null;
  observer?.observe(bar);
  bar.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', relayout);

  return {
    place,
    slide,
    release,
    stop,
    refresh,
    destroy() {
      relayout.cancel();
      observer?.disconnect();
      bar.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', relayout);
    },
  };
}

/// 步进输入：负步进按钮、可填值输入框与单位、正步进按钮依次排列。
/// `precision` 定小数位，也是输入框的步长（0 表示整数）；值与按钮都夹在 min..max 内。
/// `onChange` 在按钮点击与输入框 change / Enter 时调用，`onSubmit` 只在 Enter 时调用。
/// 返回 `{ el, value, set }`：`value()` 读当前值，`set()` 只改控件不回传。
export function stepper({
  value = 0,
  min = 0,
  max = 100,
  steps = [-1, 1],
  precision = 0,
  unit = '',
  label = '',
  className = '',
  onChange,
  onSubmit,
} = {}) {
  const el = document.createElement('div');
  el.className = `stepper stepper-input${className ? ` ${className}` : ''}`;
  const factor = 10 ** precision;

  const round = (raw) => {
    const num = Number(raw);
    const safe = Number.isFinite(num) ? num : min;
    return Math.min(max, Math.max(min, Math.round(safe * factor) / factor));
  };

  let last = round(value);

  const field = document.createElement('div');
  field.className = 'stepper-field';
  const input = document.createElement('input');
  input.type = 'number';
  input.className = 'stepper-field-value';
  input.min = String(min);
  input.max = String(max);
  input.step = String(1 / factor);
  input.value = last.toFixed(precision);
  input.setAttribute('aria-label', label || '数值');
  // 带小数的值比两位数宽，按精度留位置。
  if (precision > 0) input.style.width = '42px';
  field.appendChild(input);
  if (unit) {
    const suffix = document.createElement('span');
    suffix.className = 'stepper-unit';
    suffix.textContent = unit;
    field.appendChild(suffix);
  }

  const write = (next) => {
    last = round(next);
    input.value = last.toFixed(precision);
    return last;
  };
  const paint = (next) => {
    const painted = write(next);
    onChange?.(painted);
    return painted;
  };

  /// 输入框为空时退回上一次的确定值。
  const read = () => {
    const raw = input.value.trim();
    return raw === '' ? last : round(raw);
  };

  const makeStep = (step) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stepper-btn wide';
    const text = Number.isInteger(step) ? String(step) : step.toFixed(precision);
    button.textContent = step > 0 ? `+${text}` : text;
    button.title = `${step > 0 ? '增加' : '减少'} ${Math.abs(step)}${unit}`;
    button.addEventListener('click', () => paint(read() + step));
    return button;
  };

  for (const step of steps.filter((item) => item < 0).sort((a, b) => a - b)) el.appendChild(makeStep(step));
  el.appendChild(field);
  for (const step of steps.filter((item) => item > 0).sort((a, b) => a - b)) el.appendChild(makeStep(step));

  input.addEventListener('change', () => paint(read()));
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    paint(read());
    onSubmit?.(last);
  });

  return { el, value: () => last, set: write };
}
