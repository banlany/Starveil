// 骨架：加载期间的占位，形状与真实页面同构。
// 数据到达后由 veil() 盖在正片上方淡出，正片在它下面同时淡入。
import { motionDelay } from './motion.js';

/// 直播卡片网格：封面 + 标题 + 主播行。首页、二级分类、搜索共用。
export function skeletonGrid(count = 12) {
  const grid = document.createElement('div');
  grid.className = 'room-grid';
  for (let index = 0; index < count; index += 1) {
    const card = document.createElement('div');
    card.className = 'room-card skeleton-card';
    card.innerHTML = `
      <div class="cover skeleton"></div>
      <div class="skeleton skeleton-line" style="width:80%"></div>
      <div class="skeleton skeleton-line" style="width:46%;height:12px"></div>`;
    grid.appendChild(card);
  }
  return grid;
}

/// 分类页：两段标题 + 图标网格。加载态与横滑预览共用。
export function skeletonCategoryLines() {
  const wrap = document.createElement('div');
  const items = Array.from(
    { length: 14 },
    () => '<div class="category-item"><div class="category-icon skeleton"></div><div class="skeleton skeleton-line" style="width:56px;height:10px;margin-top:2px"></div></div>'
  ).join('');
  wrap.innerHTML = `
    <div class="skeleton skeleton-line" style="width:120px;height:24px;margin:24px 0 22px"></div>
    <div class="category-grid">${items}</div>
    <div class="skeleton skeleton-line" style="width:100px;height:22px;margin:42px 0 20px"></div>
    <div class="category-grid">${items}</div>`;
  return wrap;
}

/// 关注页：卡片模式头像居中，列表模式头像居左。
export function skeletonFollow(count = 12, { list = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = list ? 'follow-list-view' : 'follow-grid';
  const inner = list
    ? `<span class="skeleton follow-skeleton-avatar"></span>
       <div style="width:120px">
         <span class="skeleton" style="display:block;width:96px;height:13px;border-radius:var(--radius-2xs)"></span>
         <span class="skeleton" style="display:block;width:60px;height:10px;margin-top:7px;border-radius:var(--radius-2xs)"></span>
       </div>`
    : `<span class="skeleton follow-skeleton-avatar"></span>
       <div style="width:76px">
         <span class="skeleton" style="display:block;width:72px;height:13px;border-radius:var(--radius-2xs)"></span>
         <span class="skeleton" style="display:block;width:48px;height:10px;margin-top:7px;border-radius:var(--radius-2xs)"></span>
       </div>`;
  for (let index = 0; index < count; index += 1) {
    const card = document.createElement('div');
    card.className = 'follow-card skeleton-card';
    card.innerHTML = inner;
    wrap.appendChild(card);
  }
  return wrap;
}

/// 聊天区：昵称条 + 内容条，宽度错落。
export function skeletonChat(count = 8) {
  const widths = ['72%', '46%', '88%', '58%', '64%', '38%', '80%', '52%'];
  const box = document.createElement('div');
  box.className = 'chat-skeleton';
  for (let index = 0; index < count; index += 1) {
    const row = document.createElement('div');
    row.className = 'chat-skeleton-row';
    row.innerHTML = `
      <span class="skeleton chat-skeleton-name"></span>
      <span class="skeleton chat-skeleton-text" style="width:${widths[index % widths.length]}"></span>`;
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
