// 封面图延迟加载：卡片先渲染占位，图片进入视口才请求。
// 同时最多 30 张在加载；每个页面只保留视口附近约两屏、且不超过 30 张的封面，
// 其余释放，往回滚时重新加载。视口与保留范围由 IntersectionObserver 跟踪。
const MAX_ACTIVE = 30;
const MAX_KEPT = 30;
const AHEAD = 200;
const KEEP_SCREENS = 2;

const queue = [];
const queued = new Set();
const active = new Set();
// 已登记的封面与宿主卡片，以及宿主到封面的反查（一张卡片可能带多张图）。
const registry = new Map();
const hostImages = new Map();
// 每页保留的封面与距保留区的距离。
const pages = new WeakMap();
const pageOf = new WeakMap();

let viewObserver = null;
let keepObserver = null;
let keepMargin = 0;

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
  const root = pageOf.get(img) || pageRootOf(img);
  pageOf.set(img, root);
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
        // 加载期间可能已滚出保留范围，重新观察一次让范围判定落到当前布局。
        const host = registry.get(img);
        if (host) refreshHost(host);
      },
      { once: true }
    );
    img.addEventListener(
      'error',
      () => {
        // 失败的不再重试，卡片自己显示占位标题；同时退出登记，后续不再跟踪。
        img.dataset.done = 'error';
        delete img.dataset.src;
        unregister(img);
        finish();
      },
      { once: true }
    );
    img.src = src;
  }
}

/// 进入视口：标记并排队；离开视口：只清标记，释放由保留范围判定。
function onViewChange(entries) {
  for (const entry of entries) {
    const images = hostImages.get(entry.target);
    if (!images) continue;
    if (entry.isIntersecting) {
      for (const img of images) {
        img.dataset.inView = '1';
        if (img.dataset.done !== '1' && img.dataset.done !== 'error') enqueue(img);
      }
    } else {
      for (const img of images) delete img.dataset.inView;
    }
  }
  pump();
}

function distanceOf(box) {
  const limit = window.innerHeight + AHEAD;
  if (box.top > limit) return box.top - limit;
  if (box.bottom < -AHEAD) return -AHEAD - box.bottom;
  return 0;
}

/// 进入保留范围：登记到所在页；离开保留范围：从页里摘掉并释放位图。
function onKeepChange(entries) {
  for (const entry of entries) {
    const images = hostImages.get(entry.target);
    if (!images) continue;
    for (const img of images) {
      // 页面收进缓存后节点会离开文档：保留近处的封面，不在这里释放。
      if (!img.isConnected) continue;
      if (!entry.isIntersecting) {
        const root = pageOf.get(img);
        if (root) pages.get(root)?.delete(img);
        delete img.dataset.inView;
        release(img);
        continue;
      }
      const root = pageRootOf(img);
      pageOf.set(img, root);
      let set = pages.get(root);
      if (!set) pages.set(root, (set = new Map()));
      const dist = distanceOf(entry.boundingClientRect);
      set.delete(img);
      set.set(img, dist);
      if (set.size > MAX_KEPT) trimPage(root);
    }
  }
}

function disconnectObservers() {
  viewObserver?.disconnect();
  keepObserver?.disconnect();
  viewObserver = null;
  keepObserver = null;
}

function buildObservers() {
  disconnectObservers();
  keepMargin = Math.round(window.innerHeight * KEEP_SCREENS);
  viewObserver = new IntersectionObserver(onViewChange, {
    rootMargin: `${AHEAD}px 0px ${AHEAD}px 0px`,
  });
  keepObserver = new IntersectionObserver(onKeepChange, {
    rootMargin: `${keepMargin}px 0px ${keepMargin}px 0px`,
  });
  for (const host of hostImages.keys()) {
    viewObserver.observe(host);
    keepObserver.observe(host);
  }
}

/// 只在保留边距随窗口高度变化时重建，拉宽窗口不必重挂全部观察目标。
function syncObservers() {
  if (!viewObserver || !keepObserver || keepMargin !== Math.round(window.innerHeight * KEEP_SCREENS)) {
    buildObservers();
  }
}

function observeHost(host) {
  if (!viewObserver) buildObservers();
  viewObserver?.observe(host);
  keepObserver?.observe(host);
}

function unobserveHost(host) {
  viewObserver?.unobserve(host);
  keepObserver?.unobserve(host);
}

function refreshHost(host) {
  unobserveHost(host);
  viewObserver?.observe(host);
  keepObserver?.observe(host);
}

function unregister(img) {
  const host = registry.get(img);
  registry.delete(img);
  queued.delete(img);
  active.delete(img);
  pageOf.delete(img);
  if (!host) return;
  const images = hostImages.get(host);
  if (!images) return;
  images.delete(img);
  if (!images.size) {
    hostImages.delete(host);
    unobserveHost(host);
  }
}

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    resizeTimer = 0;
    syncObservers();
  }, 120);
});

/// 登记新渲染的卡片：`data-src` 的图片进入视口才加载。
export function deferCovers(root = document) {
  for (const img of root.querySelectorAll('img[data-src]')) {
    if (img.dataset.deferred === '1') continue;
    img.dataset.deferred = '1';
    const host = img.closest('.room-card') || img;
    registry.set(img, host);
    let images = hostImages.get(host);
    if (!images) {
      images = new Set();
      hostImages.set(host, images);
      observeHost(host);
    }
    images.add(img);
  }
}

/// 页面重新挂回文档：重新观察，让进入视口的封面恢复加载。
export function resumeCovers() {
  for (const host of hostImages.keys()) refreshHost(host);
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
    unregister(img);
    img.removeAttribute('src');
    delete img.dataset.done;
    delete img.dataset.inView;
  }
  pages.delete(root);
}
