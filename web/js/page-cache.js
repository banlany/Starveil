// 页面释放管理：离开的页面统一在这里决定留下还是销毁，不再分散在路由里。
// 保留与否按页面层级来（见 PAGES 的 level）：一级页在被二级页覆盖时留着，
// 二级页在被三级页覆盖时留着；回到上层时下层整批释放（dropPagesAbove）。
// 低内存档离开即释放，由 app.js 在收进缓存前判定。
import { getSetting } from './store.js';

// 同时保留的页面数上限；超出先释放最早离开的那份。
const KEEP_LIMIT = 12;
// 保留时长。
const KEEP_MS = 10 * 60 * 1000;
// 到期扫描间隔。
const SWEEP_MS = 20 * 1000;

const entries = new Map();
// 由 app.js 注入：销毁一份页面（封面登记、监听、数据槽）。
let dispose = null;

export function setPageDispose(fn) {
  dispose = typeof fn === 'function' ? fn : null;
}

/// 保留时长。
export function keepTime() {
  return KEEP_MS;
}

/// 低内存档不保留：离开的页面直接销毁。
export function keepsPages() {
  return getSetting('other.memoryLevel') !== 'low';
}

export function pageCount() {
  return entries.size;
}

/// 只读取一份页面，用于横滑预览，不从缓存里移出。
export function peekPage(key) {
  return (key && entries.get(key)) || null;
}

/// 把离开的页面放进缓存；同一槽位的旧页面直接销毁。
export function keepPage(key, entry) {
  if (!key || !entry) return;
  const stale = entries.get(key);
  entries.delete(key);
  if (stale && stale !== entry) dispose?.(stale, 'stale');
  entries.set(key, entry);
  while (entries.size > KEEP_LIMIT) {
    const oldest = entries.keys().next().value;
    const dropped = entries.get(oldest);
    entries.delete(oldest);
    dispose?.(dropped, 'stale');
  }
}

/// 取回一份页面，从缓存里移出；没命中返回 null。
export function takePage(key) {
  if (!key) return null;
  const entry = entries.get(key);
  if (!entry) return null;
  entries.delete(key);
  return entry;
}

export function dropPage(key) {
  if (!key) return;
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  dispose?.(entry, 'dropped');
}

/// 释放比当前页更深的所有页面：回到上一层时，下层不再留。
export function dropPagesAbove(level) {
  const floor = Number(level) || 1;
  for (const [key, entry] of [...entries]) {
    if ((Number(entry.level) || 1) <= floor) continue;
    entries.delete(key);
    dispose?.(entry, 'dropped');
  }
}

export function dropAllPages() {
  for (const [key, entry] of [...entries]) {
    entries.delete(key);
    dispose?.(entry, 'dropped');
  }
}

/// 按条件批量释放：屏蔽名单变了，缓存里的列表页要重新过滤一遍卡片。
export function dropPagesWhere(test) {
  for (const [key, entry] of [...entries]) {
    if (!test(entry, key)) continue;
    entries.delete(key);
    dispose?.(entry, 'dropped');
  }
}

/// 离开够久的页面整页销毁，再进来按首次渲染重新加载。
export function sweepPages() {
  if (!entries.size) return;
  const now = Date.now();
  const keep = keepTime();
  for (const [key, entry] of [...entries]) {
    if (!entry.awayAt || now - entry.awayAt < keep) continue;
    entries.delete(key);
    dispose?.(entry, 'expired');
  }
}

export function startPageSweep() {
  setInterval(sweepPages, SWEEP_MS);
}
