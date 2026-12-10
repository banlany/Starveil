// 通用 UI：卡片、提示、弹窗、空态、骨架屏。
import { api, avatarImage, coverImage, formatOnline } from './api.js';
import { toggleBlock } from './blocked.js';
import { icon, PLATFORM_META, platformIcon } from './icons.js';
import { deferCovers } from './image-cache.js';
import { motionDelay, showOnNextFrame } from './motion.js';
import { IS_MOBILE } from './platform.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/// 按钮：功能按钮只有 primary / ghost 两种底色，small 是小号，danger 是危险动作，
/// nav 用于导航型按钮（去描边）。所有按钮统一从这里出，调用方不再手写 class。
/// `attrs` 放额外属性（data-*、aria-*、条件 disabled 等），内容按纯文本转义。
export function btn({
  label = '',
  variant = '',
  small = false,
  danger = false,
  nav = false,
  icon: iconName = '',
  iconSize = 0,
  id = '',
  className = '',
  attrs = '',
  disabled = false,
} = {}) {
  const classes = ['btn', variant, small ? 'small' : '', danger ? 'danger' : '', nav ? 'nav' : '', className]
    .filter(Boolean)
    .join(' ');
  const mark = iconName ? icon(iconName, iconSize || (small ? 14 : 16)) : '';
  const extra = [id ? `id="${id}"` : '', disabled ? 'disabled' : '', attrs].filter(Boolean).join(' ');
  const text = label ? `${mark ? ' ' : ''}${escapeHtml(label)}` : '';
  return `<button class="${classes}"${extra ? ` ${extra}` : ''}>${mark}${text}</button>`;
}

function $$(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}

/// 元素内文字的左右边界，相对元素本身。跳过图标与空白，用于让下划线与文字等长。
export function textSpanOf(el) {
  if (!el) return null;
  const base = el.getBoundingClientRect();
  if (!base.width) return null;
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = Infinity;
  let right = -Infinity;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue;
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (!box.width) continue;
    left = Math.min(left, box.left);
    right = Math.max(right, box.right);
  }
  if (!Number.isFinite(left)) return null;
  return { left: left - base.left, width: right - left };
}

export function avatarHtml(name, image, size = 22, className = '') {
  const label = escapeHtml((name || '?').trim().slice(0, 1));
  const src = avatarImage(image, size);
  if (src) {
    return `<span class="avatar ${className}" style="width:${size}px;height:${size}px;font-size:${Math.max(10, size * 0.42)}px"><img src="${escapeHtml(src)}" alt="" loading="lazy" referrerpolicy="no-referrer" /><span class="avatar-fallback">${label}</span></span>`;
  }
  return `<span class="avatar avatar-text ${className}" style="width:${size}px;height:${size}px;font-size:${Math.max(10, size * 0.42)}px;--avatar-hue:${hashHue(name)}">${label}</span>`;
}

function hashHue(value) {
  let hash = 0;
  for (const char of String(value || '?')) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

export function bindImageFallback(root = document) {
  for (const img of $$('img[data-fallback], .avatar img', root)) {
    if (img.dataset.bound) continue;
    img.dataset.bound = '1';
    img.addEventListener('error', () => {
      img.classList.add('is-broken');
      img.closest('.cover')?.classList.add('cover-broken');
      img.removeAttribute('src');
    }, { once: true });
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) {
      img.classList.add('is-broken');
      img.closest('.cover')?.classList.add('cover-broken');
    }
  }
}

/// 平台标识：列表混合了多个平台时，说明这条结果来自哪个平台。
export function platformChip(platform) {
  const meta = PLATFORM_META[platform];
  if (!meta) return '';
  return `<span class="platform-chip">${escapeHtml(meta.short)}</span>`;
}

export function roomCard(room, options = {}) {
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
        <span class="live-badge${badgeText ? ' with-platform' : ''}" title="${room.live === false ? '未开播' : '直播中'}">${platformIcon(platform, 17)}${badgeText ? `<span class="badge-text">${escapeHtml(badgeText)}</span>` : ''}</span>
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
  // 入场动画只播一次：播完摘掉标记，页面被换到别处再挂回时不会重播一遍。
  card.classList.add('card-enter');
  card.addEventListener('animationend', (event) => {
    if (event.target !== card) return;
    card.classList.remove('card-enter');
    card.style.removeProperty('--card-delay');
  });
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
        toast(`已解除对「${label}」的屏蔽`, 'success');
        return;
      }
      toast(`已屏蔽「${label}」，可在 我的 → 数据 → 屏蔽设置 里解除`, 'success');
      // 卡片当场退场：留着一张刚被屏蔽的卡，看起来像没生效。
      card.classList.add('card-leave');
      const exit = motionDelay(180);
      if (exit) setTimeout(() => card.remove(), exit);
      else card.remove();
    });
  }
  return card;
}

/// 卡片入场的错峰系数：间隔随序号收窄，总时延收敛到 var(--dur-base) * 2.5，
/// 卡片再多也依次浮起。写进卡片的 `--card-delay`。
export function cardDelay(index) {
  return (2.5 * (1 - Math.pow(0.95, index))).toFixed(4);
}

export function roomGrid(rooms, options = {}) {
  const grid = document.createElement('div');
  grid.className = `room-grid ${options.className || ''}`.trim();
  for (const [index, room] of rooms.entries()) {
    const card = roomCard(room, options);
    card.style.setProperty('--card-delay', cardDelay(index));
    grid.appendChild(card);
  }
  return grid;
}

export function skeletonGrid(count = 12) {
  const grid = document.createElement('div');
  grid.className = 'room-grid';
  for (let index = 0; index < count; index += 1) {
    const card = document.createElement('div');
    card.className = 'room-card skeleton-card';
    card.innerHTML = `
      <div class="cover skeleton"></div>
      <div class="skeleton skeleton-line" style="width:80%"></div>
      <div class="skeleton skeleton-line" style="width:46%;height:12px"></div>`;
    grid.appendChild(card);
  }
  return grid;
}

/// 分类页的骨架：两段标题 + 图标网格。加载态与横滑预览共用。
export function skeletonCategoryLines() {
  const wrap = document.createElement('div');
  const items = Array.from(
    { length: 14 },
    () => '<div class="category-item"><div class="category-icon skeleton"></div><div class="skeleton skeleton-line" style="width:56px;height:10px;margin-top:2px"></div></div>'
  ).join('');
  wrap.innerHTML = `
    <div class="skeleton skeleton-line" style="width:120px;height:24px;margin:24px 0 22px"></div>
    <div class="category-grid">${items}</div>
    <div class="skeleton skeleton-line" style="width:100px;height:22px;margin:42px 0 20px"></div>
    <div class="category-grid">${items}</div>`;
  return wrap;
}

export function emptyState({ iconName = 'spark', title, text, actionLabel, onAction, compact = false }) {
  const box = document.createElement('div');
  box.className = `empty-state${compact ? ' compact' : ''}`;
  box.innerHTML = `
    <div class="empty-icon">${icon(iconName, compact ? 26 : 38)}</div>
    <h3>${escapeHtml(title)}</h3>
    ${text ? `<p>${escapeHtml(text)}</p>` : ''}
    ${actionLabel ? btn({ label: actionLabel, variant: 'primary', nav: true, className: 'empty-action' }) : ''}`;
  box.querySelector('.empty-action')?.addEventListener('click', onAction);
  return box;
}

export function toast(message, type = 'info', duration = 2400) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const item = document.createElement('div');
  item.className = `toast toast-${type}`;
  item.innerHTML = `${icon(type === 'error' ? 'info' : type === 'success' ? 'check' : 'spark', 16)}<span>${escapeHtml(message)}</span>`;
  root.appendChild(item);
  showOnNextFrame(item);
  setTimeout(() => {
    item.classList.remove('show');
    const exit = motionDelay(220);
    if (exit) setTimeout(() => item.remove(), exit);
    else item.remove();
  }, duration);
}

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
  const close = () => {
    overlay.classList.remove('show');
    const exit = motionDelay(160);
    if (exit) setTimeout(() => overlay.remove(), exit);
    else overlay.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };
  for (const action of actions) {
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
  panel.querySelector('.modal-close').addEventListener('click', close);
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) close();
  });
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey);
  overlay.appendChild(panel);
  root.appendChild(overlay);
  showOnNextFrame(overlay);
  return { close, panel };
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
    setTimeout(() => input.focus(), 50);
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
    menu.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  }
}

export function openMenu(anchor, items, { align = 'end', placement = 'bottom', gap = 6 } = {}) {
  const rect = anchor.getBoundingClientRect();
  // 下拉箭头：收起朝下，展开朝上。只认 chevron / chevronDown，其他图标不动。
  const arrow = anchor.querySelector('.ico[data-icon="chevron"], .ico[data-icon="chevronDown"]');
  const arrowSize = arrow ? Number(arrow.getAttribute('width')) || 14 : 0;
  if (arrow) arrow.outerHTML = icon('chevronUp', arrowSize);
  // 弹窗里的下拉要挂进弹窗，否则会被弹窗遮罩盖住（见 menuRoot）。
  const root = menuRoot();
  const overlay = document.createElement('div');
  overlay.className = 'menu-overlay';
  const menu = document.createElement('div');
  menu.className = `menu ${align === 'start' ? 'align-start' : ''}`;
  if (placement === 'top') {
    menu.style.bottom = `${Math.max(12, window.innerHeight - rect.top + gap)}px`;
  } else {
    menu.style.top = `${Math.min(rect.bottom + gap, window.innerHeight - 40)}px`;
  }
  if (align === 'start') {
    // 左对齐菜单，避免窄按钮的菜单向左溢出容器/窗口。
    menu.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - 190))}px`;
  } else {
    menu.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`;
  }
  for (const item of items) {
    if (item.separator) {
      menu.insertAdjacentHTML('beforeend', '<div class="menu-sep"></div>');
      continue;
    }
    const button = document.createElement('button');
    button.className = `menu-item${item.active ? ' active' : ''}`;
    button.innerHTML = `${item.icon ? icon(item.icon, 17) : ''}<span>${escapeHtml(item.label)}</span>${item.value ? `<em>${escapeHtml(item.value)}</em>` : item.active ? icon('check', 16) : ''}`;
    button.addEventListener('click', () => {
      close();
      item.onClick?.();
    });
    menu.appendChild(button);
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', onKey);
    // 先播退场再摘节点；closing 期间该 overlay 不计入「有菜单打开」。
    overlay.classList.add('closing');
    const exit = motionDelay(140);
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
    if (event.key === 'Escape') close();
  };
  overlay.appendChild(menu);
  root.appendChild(overlay);
  // 渲染后测高，超出视口时改贴另一边，仍放不下则由 max-height 限制。
  const pad = 8;
  const box = menu.getBoundingClientRect();
  if (box.top < pad) {
    menu.style.top = `${pad}px`;
    menu.style.bottom = 'auto';
  } else if (box.bottom > window.innerHeight - pad) {
    menu.style.bottom = `${pad}px`;
    menu.style.top = 'auto';
  }
  // 横向同理：右对齐的按钮贴着左边缘时，菜单会整块跑到屏幕外。
  if (box.left < pad) {
    menu.style.left = `${pad}px`;
    menu.style.right = 'auto';
  } else if (box.right > window.innerWidth - pad) {
    menu.style.right = `${pad}px`;
    menu.style.left = 'auto';
  }
  setTimeout(() => {
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', onKey);
  }, 0);
  return close;
}

/// 导出 JSON 文件，返回 `{ ok, where }`。
/// 桌面走另存对话框或浏览器下载；安卓 WebView 不处理 `a[download]`，交给原生写到「下载/Starveil」，
/// `where` 就是那个位置。
export async function saveJsonFile(filename, payload) {
  const text = JSON.stringify(payload, null, 2);
  if (IS_MOBILE) {
    try {
      return { ok: true, where: await api.saveExportFile(filename, text) };
    } catch (error) {
      toast(`导出失败：${String(error?.message || error)}`, 'error');
      return { ok: false };
    }
  }
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'JSON 备份', accept: { 'application/json': ['.json'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
      return { ok: true };
    } catch (error) {
      if (error?.name === 'AbortError') return { ok: false };
      // 某些 WebView 不允许 File System Access，回退到下载。
    }
  }
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return { ok: true };
}

export function spinner(label = '加载中…') {
  const box = document.createElement('div');
  box.className = 'loading-block';
  box.innerHTML = `<span class="spinner"></span><span>${escapeHtml(label)}</span>`;
  return box;
}

export function loadMore(text = '加载更多') {
  const box = document.createElement('button');
  box.className = 'load-more';
  box.innerHTML = `<span>${escapeHtml(text)}</span>`;
  return box;
}
