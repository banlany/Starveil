// 封面图延迟加载：卡片先渲染占位，图片进入视口才请求。
// 同时最多 30 张在加载；每个页面只保留视口附近约两屏、且不超过 30 张的封面，
// 其余按离视口由远及近释放，往回滚时重新加载。
const MAX_ACTIVE = 30;
const MAX_KEPT = 30;
const AHEAD = 200;
const KEEP_SCREENS = 2;

const queue = [];
const queued = new Set();
const active = new Set();
const registry = new Set();
const pages = new WeakMap();
const hosts = new WeakMap();
let scanQueued = false;

const inView = (img) => img.isConnected && img.dataset.inView === '1';

/// 图片所属的卡片。卡片有 content-visibility，离屏时图片自身没有盒子，量卡片。
function hostOf(img) {
  let host = hosts.get(img);
  if (!host) {
    host = img.closest('.room-card') || img;
    hosts.set(img, host);
  }
  return host;
}

/// 图片所属的页面节点：`#view` 的直接子元素。弹窗里的图归到 body 下的容器。
function pageRootOf(img) {
  let node = img;
  while (node.parentElement && node.parentElement.id !== 'view' && node.parentElement !== document.body) {
    node = node.parentElement;
  }
  return node;
}

function enqueue(img) {
  const state = img.dataset.done;
  if (state === '1' || state === 'error' || active.has(img) || queued.has(img)) return;
  queued.add(img);
  queue.push(img);
}

/// 释放解码后的位图：地址退回 `data-src`，回到视口再加载。
function release(img) {
  if (img.dataset.done !== '1') return;
  const src = img.getAttribute('src');
  if (src) img.dataset.src = src;
  img.removeAttribute('src');
  img.dataset.done = '0';
  registry.add(img);
}

/// 把一页裁到保留范围以内：由远及近释放，正在显示的封面不动。
function trimPage(root) {
  const set = pages.get(root);
  if (!set || !set.size) return;
  const maxDist = window.innerHeight * KEEP_SCREENS;
  const over = set.size > MAX_KEPT;
  // 先筛出确实要处理的：超过保留数，或已落在保留距离之外。
  const far = [];
  for (const [img, dist] of set) {
    if (inView(img)) continue;
    if (over || dist > maxDist) far.push([img, dist]);
  }
  if (!far.length) return;
  if (over) far.sort((a, b) => b[1] - a[1]);
  for (const [img, dist] of far) {
    if (set.size <= MAX_KEPT && dist <= maxDist) break;
    set.delete(img);
    release(img);
  }
}

/// 记一次使用；这一页超出保留数时释放离视口最远的。
function touch(img) {
  const root = pageRootOf(img);
  let set = pages.get(root);
  if (!set) pages.set(root, (set = new Map()));
  set.delete(img);
  set.set(img, 0);
  if (set.size > MAX_KEPT) trimPage(root);
}

function pump() {
  while (active.size < MAX_ACTIVE && queue.length) {
    const img = queue.shift();
    queued.delete(img);
    if (!img.isConnected || img.dataset.done === '1') continue;
    const src = img.dataset.src;
    if (!src) continue;
    active.add(img);
    const finish = () => {
      active.delete(img);
      pump();
    };
    img.addEventListener(
      'load',
      () => {
        img.dataset.done = '1';
        finish();
        touch(img);
      },
      { once: true }
    );
    img.addEventListener(
      'error',
      () => {
        // 失败的不再重试，卡片自己显示占位标题；同时退出登记，后续扫描不再重复量它。
        img.dataset.done = 'error';
        delete img.dataset.src;
        registry.delete(img);
        pages.get(pageRootOf(img))?.delete(img);
        finish();
      },
      { once: true }
    );
    img.src = src;
  }
}

/// 标记视口内的封面并排队。滚动与页面切换后各扫一次，滚动按帧合并。
function scan() {
  const limit = window.innerHeight + AHEAD;
  const roots = new Set();
  // scan 自身不改 registry（释放都在循环之后的 trimPage 里），可以直接迭代。
  for (const img of registry) {
    if (!img.isConnected) continue;
    const root = pageRootOf(img);
    roots.add(root);
    const box = hostOf(img).getBoundingClientRect();
    if (!box.width) {
      delete img.dataset.inView;
      continue;
    }
    // 距保留区的距离：进入视口上下 200px 内为 0，越远越大。
    const dist =
      box.top > limit ? box.top - limit : box.bottom < -AHEAD ? -AHEAD - box.bottom : 0;
    const set = pages.get(root);
    if (set?.has(img)) set.set(img, dist);
    if (dist) {
      delete img.dataset.inView;
      continue;
    }
    img.dataset.inView = '1';
    if (img.dataset.done !== '1') enqueue(img);
  }
  // 每帧收一次页内封面：滚远的那几张在这里释放，回来后由本帧的扫描重新排队。
  for (const root of roots) trimPage(root);
  pump();
}

function scheduleScan() {
  if (scanQueued) return;
  scanQueued = true;
  requestAnimationFrame(() => {
    scanQueued = false;
    scan();
  });
}

window.addEventListener('scroll', scheduleScan, { capture: true, passive: true });
window.addEventListener('resize', scheduleScan, { passive: true });

/// 登记新渲染的卡片：`data-src` 的图片进入视口才加载。
export function deferCovers(root = document) {
  for (const img of root.querySelectorAll('img[data-src]')) {
    if (img.dataset.deferred === '1') continue;
    img.dataset.deferred = '1';
    hostOf(img);
    registry.add(img);
  }
  scheduleScan();
}

/// 页面重新挂回文档：重新扫一遍视口。
export function resumeCovers() {
  scheduleScan();
}

/// 页面切走后回收：只留视口附近的封面。
export function trimCovers(root) {
  if (root) trimPage(root);
}

/// 页面被销毁：连同登记一起摘掉，别让 DOM 被缓存引用着。
/// 仍未完成的请求也一并退出排队，解码后的位图直接释放。
export function forgetCovers(root) {
  if (!root) return;
  for (const img of root.querySelectorAll('img[data-src]')) {
    registry.delete(img);
    hosts.delete(img);
    queued.delete(img);
    active.delete(img);
    img.removeAttribute('src');
    delete img.dataset.done;
    delete img.dataset.inView;
  }
  pages.delete(root);
}
