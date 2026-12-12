// 自绘悬停提示：把 `title` 搬进 `data-tip`，悬停时画 `.app-tip`。
// 只响应指针悬停；气泡是 fixed 层，不受父元素 overflow 影响。

import { motionDelay } from '../core/motion.js';

const SHOW_DELAY = 420;
const HIDE_DELAY = 40;
const GAP = 8;
const EDGE = 8;

let tip = null;
let showTimer = 0;
let hideTimer = 0;
let current = null;

/// 页面里大多数按钮是渲染出来的，首次悬停时再把 `title` 搬进 `data-tip`。
function adoptOne(el) {
  const text = el.getAttribute('title');
  if (!text) return el.dataset.tip || '';
  el.setAttribute('data-tip', text);
  el.removeAttribute('title');
  // 纯图标按钮原本靠 title 提供可读名字，搬走之后补一个 aria-label。
  if (!el.hasAttribute('aria-label') && !el.textContent.trim()) {
    el.setAttribute('aria-label', text);
  }
  return text;
}

/// 首屏已有节点的 title 先搬一次；后续节点由悬停懒搬运。
function adopt(root) {
  if (!root?.querySelectorAll) return;
  for (const el of root.querySelectorAll('[title]')) adoptOne(el);
}

function ensureTip() {
  if (tip) return tip;
  tip = document.createElement('div');
  tip.className = 'app-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.appendChild(tip);
  return tip;
}

function place(el) {
  const text = el.dataset.tip || '';
  if (!text) return;
  const box = ensureTip();
  box.textContent = text;
  box.classList.remove('is-above');
  box.hidden = false;
  // 先按「下方」摆一次量尺寸，再决定要不要翻到上方。
  const anchor = el.getBoundingClientRect();
  const size = box.getBoundingClientRect();
  let left = anchor.left + anchor.width / 2 - size.width / 2;
  left = Math.min(Math.max(EDGE, left), window.innerWidth - size.width - EDGE);
  let top = anchor.bottom + GAP;
  if (top + size.height > window.innerHeight - EDGE) {
    top = Math.max(EDGE, anchor.top - size.height - GAP);
    box.classList.add('is-above');
  }
  box.style.left = `${Math.round(left)}px`;
  box.style.top = `${Math.round(top)}px`;
  box.classList.add('is-shown');
}

function hide() {
  window.clearTimeout(showTimer);
  window.clearTimeout(hideTimer);
  current = null;
  if (!tip) return;
  tip.classList.remove('is-shown');
  tip.hidden = true;
}

function onEnter(event) {
  if (event.pointerType === 'touch') return;
  const el = event.target.closest?.('[title], [data-tip]');
  if (!el || el === current) return;
  if (!adoptOne(el)) return;
  current = el;
  window.clearTimeout(hideTimer);
  window.clearTimeout(showTimer);
  showTimer = window.setTimeout(() => {
    if (current === el && el.isConnected) place(el);
  }, SHOW_DELAY);
}

function onLeave(event) {
  const el = event.target.closest?.('[title], [data-tip]');
  if (!el || el !== current) return;
  // 在元素内部从一个子节点移到另一个子节点不算离开。
  if (event.relatedTarget && el.contains(event.relatedTarget)) return;
  window.clearTimeout(showTimer);
  const delay = motionDelay(HIDE_DELAY);
  if (delay) hideTimer = window.setTimeout(hide, delay);
  else hide();
}

export function initTooltips() {
  if (tip) return;
  ensureTip();
  adopt(document.body);

  document.addEventListener('pointerover', onEnter, { passive: true });
  document.addEventListener('pointerout', onLeave, { passive: true });
  // 点下去、滚一下、按 Esc、窗口失焦，气泡都该立刻收掉。
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide();
  });
  window.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
  // 路由切换/重新渲染时元素会被换掉，气泡跟着消失。
  window.addEventListener('simple-live:route', hide);
  window.addEventListener('simple-live:theme', hide);
}
