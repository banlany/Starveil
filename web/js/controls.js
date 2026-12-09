// 统一控件：分段筛选组与导航下划线。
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

  const relayout = () => {
    clearTimeout(timer);
    timer = setTimeout(layout, 60);
  };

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
    observer?.disconnect();
  };
  return bar;
}

/// 导航条的下划线：以导航条为坐标系，可跨过固定在左侧的页签。
/// 顶栏与直播间聊天栏共用，place 定位、slide 按进度插值、refresh 重新测量。
export function createNavUnderline(bar) {
  const underline = bar?.querySelector('.tab-underline');
  if (!underline) return null;
  let ready = false;
  let sliding = false;
  let timer = 0;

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
  const relayout = () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 80);
  };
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
      clearTimeout(timer);
      observer?.disconnect();
      bar.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', relayout);
    },
  };
}
