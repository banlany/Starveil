// 提示与加载：吐司、加载块、加载更多。

import { icon } from '../icons.js';
import { motionDelay, showOnNextFrame } from '../../core/motion.js';
import { escapeHtml } from './text.js';

export function showToast(message, type = 'info', duration = 2400) {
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

export function createSpinner(label = '加载中…') {
  const box = document.createElement('div');
  box.className = 'loading-block';
  box.innerHTML = `<span class="spinner"></span><span>${escapeHtml(label)}</span>`;
  return box;
}

export function createLoadMore(text = '加载更多') {
  const box = document.createElement('button');
  box.className = 'load-more';
  box.innerHTML = `<span>${escapeHtml(text)}</span>`;
  return box;
}
