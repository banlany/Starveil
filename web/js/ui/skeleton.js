// 骨架：加载期间的占位，形状与真实页面同构。
// 数据到达后由 veil() 盖在正片上方淡出，正片在它下面同时淡入。
import { motionDelay } from '../core/motion.js';

/// 骨架网格选择器：这些容器的卡片尺寸一致，可按真实列数补满视口。
const SKELETON_GRID = '.room-grid, .follow-grid, .follow-list-view, .fav-grid, .category-grid';

/// 骨架网格挂载后按真实列数、首卡高度与视口余高调整卡片数量。
/// 列宽规则、字号档与横竖屏切换都来自真实 CSS，不另估行高与列数。
export function fitSkeletonGrid(grid) {
  if (!grid?.isConnected || !grid.firstElementChild) return;
  const style = getComputedStyle(grid);
  const tracks = style.display.includes('grid') ? style.gridTemplateColumns.trim().split(/\s+/) : [];
  const columns = Math.max(1, tracks.filter((track) => track && track !== 'none').length);
  const cardHeight = grid.firstElementChild.getBoundingClientRect().height;
  if (!cardHeight) return;
  const rowGap = parseFloat(style.rowGap) || 0;
  const top = grid.getBoundingClientRect().top;
  const visible = Math.max(0, window.innerHeight - top);
  // 覆盖可视区域再多一行，滚到底时不露白。
  const rows = Math.max(1, Math.ceil((visible + cardHeight) / (cardHeight + rowGap)));
  const target = columns * rows;
  while (grid.children.length > target) grid.lastElementChild.remove();
  while (grid.children.length < target) grid.appendChild(grid.firstElementChild.cloneNode(true));
}

/// 给已挂载的骨架补满网格：可以是网格本身，也可以是包着网格的覆盖层。
export function fitSkeletons(root) {
  if (!root) return;
  if (root.matches?.(SKELETON_GRID)) fitSkeletonGrid(root);
  root.querySelectorAll?.(SKELETON_GRID).forEach(fitSkeletonGrid);
}

/// 直播卡片网格：封面 + 标题 + 主播行。首页、二级分类、搜索共用。
/// 文字区沿用真实卡片的 .room-title / .room-meta，行高与内外边距随字号档位一起变，卡片高度与真实卡片一致。
export function skeletonGrid(count = 12) {
  const grid = document.createElement('div');
  grid.className = 'room-grid';
  for (let index = 0; index < count; index += 1) {
    const card = document.createElement('div');
    card.className = 'room-card skeleton-card';
    card.innerHTML = `
      <div class="cover skeleton"></div>
      <h3 class="room-title"><span class="skeleton skeleton-bar" style="width:78%"></span></h3>
      <div class="room-meta">
        <span class="skeleton skeleton-dot"></span>
        <span class="room-user"><span class="skeleton skeleton-bar" style="width:42px"></span></span>
      </div>`;
    grid.appendChild(card);
  }
  return grid;
}

/// 分类页：两段标题 + 图标网格。加载态与横滑预览共用。
export function skeletonCategoryLines() {
  const items = Array.from(
    { length: 14 },
    () => `<div class="category-item skeleton-card"><span class="category-icon skeleton"></span><span class="category-name"><span class="skeleton skeleton-bar" style="width:56px"></span></span></div>`
  ).join('');
  const section = (titleWidth) => `
    <section class="category-section">
      <h2 class="category-title"><span class="skeleton skeleton-bar" style="width:${titleWidth}px"></span></h2>
      <div class="category-grid">${items}</div>
    </section>`;
  const wrap = document.createElement('div');
  wrap.innerHTML = `${section(120)}${section(100)}`;
  return wrap;
}

/// 关注页：卡片模式头像居中，列表模式头像居左。
/// 头像与文字行沿用真实卡片的 .avatar / .follow-name / .follow-meta，卡片高度与真实卡片一致。
/// avatar 传卡片模式的头像边长，跟随真实卡片的取值（桌面 62、手机 46）。
export function skeletonFollow(count = 12, { list = false, avatar = 62 } = {}) {
  const wrap = document.createElement('div');
  wrap.className = list ? 'follow-list-view' : 'follow-grid';
  const size = list ? 44 : avatar;
  const nameWidth = Math.round(size * 1.2);
  const metaWidth = Math.round(size * 0.8);
  const inner = `<span class="avatar skeleton" style="width:${size}px;height:${size}px"></span>
       <div class="follow-text">
         <div class="follow-name"><span class="skeleton skeleton-bar" style="width:${nameWidth}px"></span></div>
         <div class="follow-meta"><span class="skeleton skeleton-bar" style="width:${metaWidth}px"></span></div>
       </div>`;
  for (let index = 0; index < count; index += 1) {
    const card = document.createElement('div');
    card.className = 'follow-card skeleton-card';
    card.innerHTML = inner;
    wrap.appendChild(card);
  }
  return wrap;
}

/// 书签页：名称、平台与取消按钮占位，与真实书签卡片同结构。
export function skeletonFavorites(count = 8) {
  const grid = document.createElement('div');
  grid.className = 'fav-grid';
  for (let index = 0; index < count; index += 1) {
    const card = document.createElement('article');
    card.className = 'fav-card skeleton-card';
    card.innerHTML = `
      <div class="fav-main">
        <div class="fav-name"><span class="skeleton skeleton-bar" style="width:64%"></span></div>
        <div class="fav-meta"><span class="skeleton skeleton-bar" style="width:46%"></span></div>
        <span class="fav-remove skeleton" style="width:64px"></span>
      </div>
      <span class="fav-icon skeleton"></span>`;
    grid.appendChild(card);
  }
  return grid;
}

/// 聊天区：昵称条 + 内容条，宽度错落。每行沿用 .chat-line 的字号与行高。
export function skeletonChat(count = 8) {
  const widths = ['72%', '46%', '88%', '58%', '64%', '38%', '80%', '52%'];
  const box = document.createElement('div');
  box.className = 'chat-skeleton';
  for (let index = 0; index < count; index += 1) {
    const row = document.createElement('div');
    row.className = 'chat-line chat-skeleton-row';
    row.innerHTML = `<span class="skeleton chat-skeleton-name"></span><span class="skeleton chat-skeleton-text" style="width:${widths[index % widths.length]}"></span>`;
    box.appendChild(row);
  }
  return box;
}

/// 把骨架包成覆盖层：父容器需要 position: relative，正片仍在文档流里占位。
export function veil(node) {
  const box = document.createElement('div');
  box.className = 'skeleton-veil';
  box.appendChild(node);
  return box;
}

/// 淡出并移除骨架；动效关闭时当场移除。
export function dismissVeil(box) {
  if (!box || !box.isConnected) return;
  const exit = motionDelay(140);
  if (!exit) {
    box.remove();
    return;
  }
  box.classList.add('skeleton-out');
  setTimeout(() => box.remove(), exit);
}
