// 封面图延迟加载：卡片先渲染占位，图片进入视口才请求。
// 同时最多 30 张在加载；每个页面保留 30 张已加载的封面，超出按最久未用释放。
const MAX_ACTIVE = 30;
const MAX_KEPT = 30;
const AHEAD = 200;

const queue = [];
const queued = new Set();
const active = new Set();
const registry = new Set();
const pages = new WeakMap();
let scanQueued = false;

const inView = (img) => img.isConnected && img.dataset.inView === '1';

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

/// 把一页裁到保留数以内；正在显示的封面不动。
function trimPage(root) {
  const set = pages.get(root);
  if (!set) return;
  for (const img of [...set.keys()]) {
    if (set.size <= MAX_KEPT) return;
    if (inView(img)) continue;
    set.delete(img);
    release(img);
  }
}

/// 记一次使用；这一页超出保留数时释放最久未用的。
function touch(img) {
  const root = pageRootOf(img);
  let set = pages.get(root);
  if (!set) pages.set(root, (set = new Map()));
  set.delete(img);
  set.set(img, true);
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
        // 失败的不再重试，卡片自己显示占位标题。
        img.dataset.done = 'error';
        delete img.dataset.src;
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
  for (const img of [...registry]) {
    if (!img.isConnected) continue;
    const box = img.getBoundingClientRect();
    if (!box.width || box.top > limit || box.bottom < -AHEAD) {
      delete img.dataset.inView;
      continue;
    }
    img.dataset.inView = '1';
    if (img.dataset.done !== '1') enqueue(img);
  }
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
    registry.add(img);
  }
  scheduleScan();
}

/// 页面重新挂回文档：重新扫一遍视口。
export function resumeCovers() {
  scheduleScan();
}

/// 页面切走后回收：这一页只留最近加载的 30 张。
export function trimCovers(root) {
  if (root) trimPage(root);
}

/// 页面被销毁：连同登记一起摘掉，别让 DOM 被缓存引用着。
export function forgetCovers(root) {
  if (!root) return;
  for (const img of root.querySelectorAll('img[data-src]')) registry.delete(img);
  pages.delete(root);
}
