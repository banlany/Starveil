// 卡片菜单：桌面右键、触屏长按与键盘菜单键共用一份菜单。
import { motionDelay } from '../../core/motion.js';
import { isFollowing, toggleFollow } from '../../data/store/follow.js';
import { isAreaBlocked, isBlocked, toggleBlock, toggleBlockArea } from '../../cards/blocked.js';
import { showToast } from './feedback.js';
import { confirmDialog, openMenu } from './overlay.js';

const LONG_PRESS_MS = 450;
const MOVE_LIMIT = 8;

/// 长按抬手后浏览器会补发一次 click：抬手时记下这张卡片，吞掉落在它上面的那次 click。
let blockedClick = null;
document.addEventListener(
  'click',
  (event) => {
    const pending = blockedClick;
    if (!pending) return;
    blockedClick = null;
    if (Date.now() > pending.until || !pending.card.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
  },
  true
);

/// 屏蔽主播：确认框、写入与卡片退场，和封面右上角的屏蔽按钮共用。
export async function blockAnchorFromCard(card, room) {
  const label = room.user_name || room.title || '这个主播';
  const ok = await confirmDialog({
    title: '屏蔽主播',
    text: `屏蔽后「${label}」不再出现在主页与分区直播，搜索里仍能找到。之后可以在 我的 → 数据 → 屏蔽设置 里解除。`,
    okLabel: '屏蔽',
    danger: true,
  });
  if (!ok) return;
  const blocked = toggleBlock(room);
  if (!blocked) {
    showToast(`已解除对「${label}」的屏蔽`, 'success');
    return;
  }
  showToast(`已屏蔽「${label}」，可在 我的 → 数据 → 屏蔽设置 里解除`, 'success');
  leaveCard(card);
}

async function blockAreaFromCard(card, room) {
  const area = String(room.area || '').trim();
  if (!area) return;
  const ok = await confirmDialog({
    title: '屏蔽分区',
    text: `屏蔽后「${area}」分区下的直播不再出现在主页与分区直播，搜索里仍能找到。之后可以在 我的 → 数据 → 屏蔽设置 里解除。`,
    okLabel: '屏蔽',
    danger: true,
  });
  if (!ok) return;
  const blocked = toggleBlockArea(room.platform, area);
  if (!blocked) {
    showToast(`已解除分区「${area}」的屏蔽`, 'success');
    return;
  }
  showToast(`已屏蔽分区「${area}」，可在 我的 → 数据 → 屏蔽设置 里解除`, 'success');
  leaveCard(card);
}

/// 解除屏蔽直接生效，不再弹确认；确认框只用于屏蔽。
function unblockAnchor(room) {
  const label = room.user_name || room.title || '这个主播';
  toggleBlock(room);
  showToast(`已解除对「${label}」的屏蔽`, 'success');
}

function unblockArea(room, area) {
  toggleBlockArea(room.platform, area);
  showToast(`已解除分区「${area}」的屏蔽`, 'success');
}

function leaveCard(card) {
  // 卡片当场退场：留着一张刚被屏蔽的卡，看起来像没生效。
  card.classList.add('card-leave');
  const exit = motionDelay(180);
  if (exit) setTimeout(() => card.remove(), exit);
  else card.remove();
}

function buildItems(card, room, options) {
  const following = isFollowing(room.platform, room.room_id);
  const items = [
    { label: '打开直播间', icon: 'play', onClick: () => options.onOpen?.() },
    { separator: true },
    {
      label: '关注',
      icon: following ? 'followFilled' : 'follow',
      active: following,
      onClick: () => {
        const next = toggleFollow(room);
        showToast(next ? '已关注，主播开播时可以在关注页找到' : '已取消关注', next ? 'success' : 'info');
      },
    },
  ];
  const name = room.user_name || room.title || '未知主播';
  const area = String(room.area || '').trim();
  const anchorBlocked = isBlocked(room);
  const areaBlocked = area ? isAreaBlocked(room.platform, area) : false;
  items.push({ separator: true });
  items.push({
    label: anchorBlocked ? `解除屏蔽主播：${name}` : `不看主播：${name}`,
    icon: 'ban',
    onClick: () => (anchorBlocked ? unblockAnchor(room) : blockAnchorFromCard(card, room)),
  });
  if (area) {
    items.push({
      label: areaBlocked ? `解除屏蔽分区：${area}` : `不看分区：${area}`,
      icon: 'ban',
      onClick: () => (areaBlocked ? unblockArea(room, area) : blockAreaFromCard(card, room)),
    });
  }
  return items;
}

/// 给卡片接上右键、长按与键盘菜单键：弹出时调用 getItems() 取菜单项。
export function bindMenuTrigger(card, getItems) {
  const openAtPoint = (x, y) => openMenu(null, getItems(), { x, y });
  // 长按与键盘菜单键：菜单贴卡片下方、左边缘对齐卡片，下方放不下时由 openMenu 翻到上方。
  const openAtCard = () => openMenu(card, getItems(), { align: 'start' });

  let longPressedAt = 0;
  card.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (Date.now() - longPressedAt < 1000) return;
    openAtPoint(event.clientX, event.clientY);
  });

  let timer = 0;
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  // 本次触摸长按已弹出菜单：等抬手时吞掉随之而来的 click，避免顺手进了直播间。
  let openedByTouch = false;
  const onHide = () => {
    if (document.visibilityState !== 'visible') cancelPress();
  };
  const clearPending = () => {
    if (timer) clearTimeout(timer);
    timer = 0;
    window.removeEventListener('scroll', cancelPress, true);
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('blur', cancelPress);
  };
  function cancelPress() {
    clearPending();
    pointerId = null;
    openedByTouch = false;
  }
  function fire() {
    timer = 0;
    clearPending();
    pointerId = null;
    openedByTouch = true;
    longPressedAt = Date.now();
    navigator.vibrate?.(12);
    openAtCard();
  }
  card.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' || !event.isPrimary) return;
    // 屏蔽按钮等卡片内控件自己处理点击，不参与长按。
    if (event.target.closest('button, a')) return;
    cancelPress();
    pointerId = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    window.addEventListener('scroll', cancelPress, true);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('blur', cancelPress);
    timer = setTimeout(fire, LONG_PRESS_MS);
  });
  card.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pointerId) return;
    if (Math.hypot(event.clientX - startX, event.clientY - startY) > MOVE_LIMIT) cancelPress();
  });
  card.addEventListener('pointerup', (event) => {
    if (openedByTouch && event.pointerType !== 'mouse') {
      blockedClick = { card, until: Date.now() + 600 };
    }
    cancelPress();
  });
  card.addEventListener('pointercancel', cancelPress);
  card.addEventListener('pointerleave', () => {
    if (timer) cancelPress();
  });

  card.addEventListener('keydown', (event) => {
    if (event.target !== card) return;
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      openAtCard();
    }
  });
}

export function bindCardMenu(card, rawRoom, options = {}) {
  const room = { ...rawRoom, platform: rawRoom.platform || options.platform || 'bilibili' };
  bindMenuTrigger(card, () => buildItems(card, room, options));
}
