// 应用内统一提示：顶部通知条，可承载多种类型（信息、成功、提醒、新功能、观看报告）。
// 需要停留并可带动作的提示都用这里；短暂的操作反馈仍走 showToast。
// 已读或关闭的通知记在本地，按 id 不再出现；多条时按优先级一次显示一条，处理完换下一条。
import { icon } from '../icons.js';
import { escapeHtml } from './text.js';

const STORAGE_KEY = 'simple-live.notices.v1';
const MAX_DISMISSED = 80;

export const NOTICE_TYPES = {
  info: { icon: 'info' },
  success: { icon: 'check' },
  warning: { icon: 'info' },
  feature: { icon: 'spark' },
  report: { icon: 'timer' },
};

let notices = [];
let seq = 0;
let dismissed = new Set(loadDismissed());
let root = null;
let routeVisible = true;

function loadDismissed() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return Array.isArray(data.dismissed) ? data.dismissed.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function saveDismissed() {
  try {
    const list = [...dismissed].slice(-MAX_DISMISSED);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ dismissed: list }));
  } catch {
    /* 写不进去时只在本次会话内不再显示 */
  }
}

function currentNotice() {
  return notices
    .filter((item) => !dismissed.has(item.id))
    .sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.seq - b.seq)[0] || null;
}

function renderNoticeBar() {
  if (!root) return;
  const notice = currentNotice();
  root.classList.toggle('is-hidden', !routeVisible || !notice);
  if (!notice) {
    root.replaceChildren();
    return;
  }
  const kind = NOTICE_TYPES[notice.kind] ? notice.kind : 'info';
  const bar = document.createElement('div');
  bar.className = `notice-bar notice-${kind}`;
  bar.setAttribute('role', 'status');
  bar.innerHTML = `
    <span class="notice-icon">${icon(NOTICE_TYPES[kind].icon, 18)}</span>
    <div class="notice-text">
      <strong class="notice-title">${escapeHtml(notice.title || '')}</strong>
      ${notice.text ? `<span class="notice-desc">${escapeHtml(notice.text)}</span>` : ''}
    </div>`;
  if (notice.actionLabel && typeof notice.onAction === 'function') {
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'notice-action';
    action.textContent = notice.actionLabel;
    action.addEventListener('click', () => {
      const id = notice.id;
      const run = notice.onAction;
      dismissNotice(id);
      run();
    });
    bar.appendChild(action);
  }
  if (notice.dismissible !== false) {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'notice-close';
    close.title = '关闭';
    close.setAttribute('aria-label', '关闭提示');
    close.innerHTML = icon('close', 16);
    close.addEventListener('click', () => dismissNotice(notice.id));
    bar.appendChild(close);
  }
  root.replaceChildren(bar);
}

/// 发布一条提示；同一 id 重复发布只保留最新一条，已读或关闭过的不再出现。
export function publishNotice(input) {
  if (!input) return false;
  const id = String(input.id || `notice-${++seq}`);
  if (dismissed.has(id)) return false;
  seq += 1;
  notices = [...notices.filter((item) => item.id !== id), { ...input, id, seq }];
  renderNoticeBar();
  return true;
}

/// 标记已读并移出：报告上线提示在进入报告页或点击查看后调用。
export function dismissNotice(id) {
  if (!id) return;
  dismissed.add(String(id));
  saveDismissed();
  notices = notices.filter((item) => item.id !== String(id));
  renderNoticeBar();
}

export function isNoticeDismissed(id) {
  return dismissed.has(String(id));
}

export function mountNoticeBar(element) {
  root = element || null;
  renderNoticeBar();
}

/// 由外壳按当前页面决定是否显示：只在带导航的一级页面露出。
export function setNoticeBarVisible(visible) {
  routeVisible = Boolean(visible);
  renderNoticeBar();
}
