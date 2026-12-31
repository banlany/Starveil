// 浮层：弹窗、确认框、输入框、下拉菜单。
// 挂载点在 `#overlay-root`；全屏时改挂全屏元素，否则浮层看不见。

import { icon } from '../icons.js';
import { motionDelay, showOnNextFrame } from '../../core/motion.js';
import { escapeHtml } from './text.js';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const INPUT_SELECTOR = 'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])';

/// 输入框按函数取当前值，菜单展开期间可按需刷新。
const itemValue = (item) => (typeof item.value === 'function' ? String(item.value() ?? '') : item.value || '');

function portalRoot() {
  const fullscreen = document.fullscreenElement;
  if (fullscreen && fullscreen !== document.documentElement) return fullscreen;
  return document.getElementById('overlay-root');
}

/// 菜单挂载点：有弹窗时挂进最上层弹窗，避免被遮罩覆盖。
function menuRoot() {
  const modals = document.querySelectorAll('.modal-overlay');
  return modals.length ? modals[modals.length - 1] : portalRoot();
}

export function openModal({ title = '', subtitle = '', body, actions = [], width = 460, className = '', onClose }) {
  const root = portalRoot();
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const panel = document.createElement('div');
  panel.className = `modal ${className}`.trim();
  panel.style.maxWidth = `${width}px`;
  panel.innerHTML = `
    <div class="modal-head">
      <div><h2>${escapeHtml(title)}</h2>${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}</div>
      <button class="icon-btn modal-close" aria-label="关闭">${icon('close', 18)}</button>
    </div>
    <div class="modal-body"></div>
    <div class="modal-actions"></div>`;
  const bodyNode = panel.querySelector('.modal-body');
  if (typeof body === 'string') bodyNode.innerHTML = body;
  else if (body) bodyNode.appendChild(body);
  const actionNode = panel.querySelector('.modal-actions');
  let closed = false;
  const close = () => {
    // 退场动画期间节点还在文档里，重复触发（双击关闭、动作里先关再自动关）只算一次。
    if (closed) return;
    closed = true;
    overlay.classList.remove('show');
    const exit = motionDelay(110);
    if (exit) setTimeout(() => overlay.remove(), exit);
    else overlay.remove();
    document.removeEventListener('keydown', onKey);
    const activeEl = document.activeElement;
    if (previousFocus?.isConnected && (!activeEl || activeEl === document.body || panel.contains(activeEl))) {
      previousFocus.focus({ preventScroll: true });
    }
    onClose?.();
  };
  const renderActions = (list = []) => {
    actionNode.replaceChildren();
    for (const action of list) {
      const button = document.createElement('button');
      button.className = `btn ${action.kind || 'ghost'}`;
      button.textContent = action.label;
      button.addEventListener('click', () => {
        if (action.onClick) {
          const result = action.onClick(close);
          if (result === false) return;
        }
        if (action.close !== false) close();
      });
      actionNode.appendChild(button);
    }
  };
  renderActions(actions);
  panel.querySelector('.modal-close').addEventListener('click', close);
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) close();
  });
  const isTopOverlay = () => {
    const all = document.querySelectorAll('.modal-overlay');
    return all[all.length - 1] === overlay;
  };
  const onKey = (event) => {
    if (!isTopOverlay()) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusables = [...panel.querySelectorAll(FOCUSABLE)].filter(
      (el) => !el.closest('[hidden]') && !el.closest('.hidden')
    );
    if (!focusables.length) {
      event.preventDefault();
      panel.querySelector('.modal-close')?.focus({ preventScroll: true });
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const activeEl = document.activeElement;
    if (!panel.contains(activeEl)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus({ preventScroll: true });
    } else if (event.shiftKey && activeEl === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && activeEl === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  };
  document.addEventListener('keydown', onKey);
  overlay.appendChild(panel);
  root.appendChild(overlay);
  showOnNextFrame(overlay);
  // 首个可见输入控件直接可输入；没有输入项的弹窗把焦点落在关闭按钮上。
  const firstInput = [...panel.querySelectorAll(INPUT_SELECTOR)].find(
    (el) => !el.closest('[hidden]') && !el.closest('.hidden')
  );
  (firstInput || panel.querySelector('.modal-close'))?.focus({ preventScroll: true });
  const titleNode = panel.querySelector('.modal-head h2');
  return {
    close,
    panel,
    setTitle: (text) => {
      titleNode.textContent = text;
    },
    setActions: renderActions,
  };
}

export function confirmDialog({ title = '确认', text = '', okLabel = '确定', cancelLabel = '取消', danger = false } = {}) {
  return new Promise((resolve) => {
    openModal({
      title,
      width: 400,
      body: `<p class="modal-text">${escapeHtml(text)}</p>`,
      actions: [
        { label: cancelLabel, kind: 'ghost nav', onClick: () => resolve(false) },
        { label: okLabel, kind: danger ? 'danger' : 'primary', onClick: () => resolve(true) },
      ],
      onClose: () => resolve(false),
    });
  });
}

export function promptDialog({ title = '输入', text = '', placeholder = '', value = '', okLabel = '确定' } = {}) {
  return new Promise((resolve) => {
    let resolved = false;
    const body = document.createElement('div');
    body.innerHTML = `${text ? `<p class="modal-text">${escapeHtml(text)}</p>` : ''}<input class="input modal-input" type="text" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(value)}" />`;
    const modal = openModal({
      title,
      width: 420,
      body,
      actions: [
        { label: '取消', kind: 'ghost nav', onClick: () => { resolved = true; resolve(null); } },
        {
          label: okLabel,
          kind: 'primary',
          onClick: () => {
            resolved = true;
            resolve(body.querySelector('input').value.trim());
          },
        },
      ],
      onClose: () => {
        if (!resolved) resolve(null);
      },
    });
    const input = body.querySelector('input');
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        modal.panel.querySelector('.modal-actions .primary')?.click();
      }
    });
  });
}

/// 关掉当前所有浮层。走各自的关闭流程，否则节点被摘掉后，挂在 document 上的监听不会解绑。
export function dismissOverlays() {
  for (const modal of document.querySelectorAll('.modal-overlay')) {
    modal.querySelector('.modal-close')?.click();
  }
  for (const menu of document.querySelectorAll('.menu-overlay:not(.closing)')) {
    menu.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  }
}

/// 打开菜单：anchor 为锚点元素时按元素位置排布；传 x / y 时按坐标点排布（卡片右键与长按）。
export function openMenu(anchor, items, { align = 'end', placement = 'bottom', gap = 6, live = false, x, y } = {}) {
  const focusBefore = document.activeElement;
  const atPoint = Number.isFinite(x) && Number.isFinite(y);
  const rect = atPoint ? null : anchor.getBoundingClientRect();
  // 下拉箭头：收起朝下，展开朝上。只认 chevron / chevronDown，其他图标不动。
  const arrow = atPoint ? null : anchor.querySelector('.ico[data-icon="chevron"], .ico[data-icon="chevronDown"]');
  const arrowSize = arrow ? Number(arrow.getAttribute('width')) || 14 : 0;
  if (arrow) arrow.outerHTML = icon('chevronUp', arrowSize);
  // 弹窗里的下拉要挂进弹窗，否则会被弹窗遮罩盖住（见 menuRoot）。
  const root = menuRoot();
  const overlay = document.createElement('div');
  overlay.className = 'menu-overlay';
  const menu = document.createElement('div');
  menu.className = `menu ${align === 'start' ? 'align-start' : ''}`;
  menu.setAttribute('role', 'menu');
  if (atPoint) {
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
  } else {
    if (placement === 'top') {
      menu.style.bottom = `${Math.max(12, window.innerHeight - rect.top + gap)}px`;
    } else {
      menu.style.top = `${Math.min(rect.bottom + gap, window.innerHeight - 40)}px`;
    }
    if (align === 'start') {
      // 左对齐菜单，靠左放置；横向溢出在测宽后夹回视口。
      menu.style.left = `${Math.max(12, rect.left)}px`;
    } else {
      menu.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`;
    }
  }
  const liveBindings = [];
  for (const item of items) {
    if (item.separator) {
      menu.insertAdjacentHTML('beforeend', '<div class="menu-sep"></div>');
      continue;
    }
    const button = document.createElement('button');
    button.className = `menu-item${item.active ? ' active' : ''}`;
    button.setAttribute('role', 'menuitem');
    const liveValue = live && typeof item.value === 'function';
    const value = itemValue(item);
    button.innerHTML = `${item.icon ? icon(item.icon, 17) : ''}<span>${escapeHtml(item.label)}</span>${liveValue || value ? `<em>${escapeHtml(value)}</em>` : item.active ? icon('check', 16) : ''}`;
    if (liveValue) {
      const em = button.querySelector('em');
      if (em) liveBindings.push({ read: item.value, node: em });
    }
    button.addEventListener('click', () => {
      close();
      item.onClick?.();
    });
    menu.appendChild(button);
  }
  const buttons = [...menu.querySelectorAll('.menu-item')];
  let closed = false;
  let liveTimer = 0;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(liveTimer);
    liveTimer = 0;
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKey);
    // 焦点还在菜单里（或菜单按钮被移除后落到 body）时，还给打开前的元素。
    const active = document.activeElement;
    if (
      focusBefore?.isConnected &&
      typeof focusBefore.focus === 'function' &&
      (!active || active === document.body || menu.contains(active))
    ) {
      focusBefore.focus({ preventScroll: true });
    }
    // 先播退场再摘节点；closing 期间该 overlay 不计入「有菜单打开」。
    overlay.classList.add('closing');
    const exit = motionDelay(110);
    if (exit) setTimeout(() => overlay.remove(), exit);
    else overlay.remove();
    if (arrowSize) {
      const open = anchor.querySelector('.ico[data-icon="chevronUp"]');
      if (open) open.outerHTML = icon('chevronDown', arrowSize);
    }
  };
  const outside = (event) => {
    if (!menu.contains(event.target)) close();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') {
      close();
      return;
    }
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = current < 0 ? (step > 0 ? 0 : buttons.length - 1) : (current + step + buttons.length) % buttons.length;
      buttons[next].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      buttons[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      buttons[buttons.length - 1].focus();
    }
  };
  overlay.appendChild(menu);
  root.appendChild(overlay);
  // 渲染后测高，超出视口时翻转或夹回视口，仍放不下则由 max-height 限制。
  const pad = 8;
  const box = menu.getBoundingClientRect();
  if (atPoint) {
    // 坐标锚定：右 / 下放不下时以锚点为基准向左 / 上翻，保持贴住锚点。
    let left = x;
    let top = y;
    if (box.right > window.innerWidth - pad) left = x - box.width;
    if (box.bottom > window.innerHeight - pad) top = y - box.height;
    menu.style.left = `${Math.max(pad, Math.min(left, window.innerWidth - pad - box.width))}px`;
    menu.style.top = `${Math.max(pad, Math.min(top, window.innerHeight - pad - box.height))}px`;
  } else {
    if (box.top < pad) {
      menu.style.top = `${pad}px`;
      menu.style.bottom = 'auto';
    } else if (box.bottom > window.innerHeight - pad) {
      // 下方放不下：改贴锚点上方，上方也不够时夹回视口顶部。
      menu.style.top = `${Math.max(pad, rect.top - gap - box.height)}px`;
      menu.style.bottom = 'auto';
    }
    // 横向同理：右对齐的按钮贴着左边缘时会整块跑到屏幕外。
    if (box.left < pad) {
      menu.style.left = `${pad}px`;
      menu.style.right = 'auto';
    } else if (box.right > window.innerWidth - pad) {
      menu.style.left = `${Math.max(pad, window.innerWidth - pad - box.width)}px`;
      menu.style.right = 'auto';
    }
  }
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', onKey);
    buttons[0]?.focus({ preventScroll: true });
  }, 0);
  if (liveBindings.length) {
    liveTimer = setInterval(() => {
      for (const binding of liveBindings) {
        const next = String(binding.read() ?? '');
        if (binding.node.textContent !== next) binding.node.textContent = next;
      }
    }, 400);
  }
  return close;
}
