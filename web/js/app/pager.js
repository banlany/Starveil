// 页面释放管理：离开的页面统一在这里决定留下还是销毁，不再分散在路由里。
// 保留与否按页面层级来（见 PAGES 的 level）：一级页在被二级页覆盖时留着，
// 二级页在被三级页覆盖时留着；回到上层时下层整批释放（dropPagesAbove）。
// 低内存档离开即释放，由 app.js 在收进缓存前判定。
import { getSetting } from '../data/store/index.js';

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

/// 一份缓存页的保留时长（毫秒）：设置页用它写「超过 N 分钟整页释放」。
export function pageKeepMs() {
  return KEEP_MS;
}

/// 低内存档不保留：离开的页面直接销毁。
export function hasPageCache() {
  return getSetting('other.memoryLevel') !== 'low';
}

/// 当前留在缓存里的页面数。
export function cachedPageCount() {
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
  const keep = pageKeepMs();
  for (const [key, entry] of [...entries]) {
    if (!entry.awayAt || now - entry.awayAt < keep) continue;
    entries.delete(key);
    dispose?.(entry, 'expired');
  }
}

export function startPageSweep() {
  setInterval(sweepPages, SWEEP_MS);
}

// ------------------------------------------------------------ 页面地址
// 页面层级地址：一级页在最底，当前页在顶，形如「首页 / 分类 / 直播间」。
// 由 app.js 在路由切换时写入，缓存释放与「内存管理」里的路径显示都读这里。
// 只存文字，不持有页面节点，避免和页面上面的缓存互相引用。

let path = [];

/// 换掉整条地址。调用方传已经算好的标题数组，从一级页到当前页。
/// 连续同名（直播间换直播间、同一页换参数）只留一项。
export function setPagePath(titles) {
  const next = [];
  for (const title of Array.isArray(titles) ? titles : []) {
    if (!title || title === next[next.length - 1]) continue;
    next.push(title);
  }
  path = next;
}

/// 当前地址的文字形式；没有地址时返回空串。
export function pagePathLabel() {
  return path.join(' / ');
}

/// 地址的层数，即当前页在第几级。
export function pageDepth() {
  return path.length;
}
