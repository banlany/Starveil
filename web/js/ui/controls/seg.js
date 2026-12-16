// 分段组：容器淡底描边，选中段用淡主题色滑块。
import { escapeHtml } from '../components/index.js';
import { asList } from './list.js';

/// items 为 [{ value, label, count, icon }]，项数固定，不折叠、不省略，放不下时整条折行。
/// 多选（`multi`）：`active` 传数组，点段切换选中，`value === 'all'` 清空其余。
export function createSegGroup({ items, active, onPick, label = '', small = false, className = '', multi = false }) {
  const bar = document.createElement('div');
  bar.className = `seg${small ? ' small' : ''}${className ? ` ${className}` : ''}`;
  bar.setAttribute('role', 'group');
  if (label) bar.setAttribute('aria-label', label);

  let current = multi ? new Set(asList(active)) : active;

  function isOn(value) {
    return multi ? (value === 'all' ? current.size === 0 : current.has(value)) : value === current;
  }

  const buttons = items.map((item) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'seg-item';
    button.dataset.value = String(item.value);
    button.disabled = Boolean(item.disabled);
    const count = item.count === undefined || item.count === null ? '' : `<span class="seg-count">${item.count}</span>`;
    button.innerHTML = `${item.icon || ''}<span>${escapeHtml(item.label)}</span>${count}`;
    button.addEventListener('click', () => {
      if (item.disabled) return;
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

  bar.append(...buttons);

  function paint() {
    for (const button of buttons) {
      const on = isOn(button.dataset.value);
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
    }
  }

  paint();

  bar.setActive = (value) => {
    current = multi ? new Set(asList(value)) : value;
    paint();
  };
  return bar;
}
