// 页面释放管理：离开的页面统一在这里决定留下还是销毁，不再分散在路由里。
// 页面按资源依赖分三类（PAGES 的 cache 字段）：
//   resource —— 需要平台资源（封面、标题、图标），整页留在内存里，到期释放；
//   plain    —— 不依赖平台资源，离开即释放；
//   other    —— 其他页面，离开即释放；页面自身持有的连接由它的 cleanup 断开。
import { getSetting } from './store.js';

export const PAGE_RESOURCE = 'resource';
export const PAGE_PLAIN = 'plain';
export const PAGE_OTHER = 'other';

// 同时保留的页面数上限；超出先释放最早离开的那份。
const KEEP_LIMIT = 12;
// 资源页的保留时长：默认 10 分钟，低内存档 1 分钟。
const KEEP_MS = 10 * 60 * 1000;
const KEEP_MS_LOW = 60 * 1000;
// 到期扫描间隔。
const SWEEP_MS = 20 * 1000;

const entries = new Map();
// 由 app.js 注入：销毁一份页面（封面登记、监听、数据槽）。
let dispose = null;

export function setPageDispose(fn) {
  dispose = typeof fn === 'function' ? fn : null;
}

/// 当前内存管理等级下的保留时长。
export function keepTime() {
  return getSetting('other.memoryLevel') === 'low' ? KEEP_MS_LOW : KEEP_MS;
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
