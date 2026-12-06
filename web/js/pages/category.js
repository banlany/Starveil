// 分类：常看列表，或一级分区纵向排列、二级分类图标网格。
import { api, categoryImage } from '../api.js';
import { icon, PLATFORM_META, platformIcon } from '../icons.js';
import { categorySlot, state } from '../store.js';
import { loadCategoryFavorites, removeCategoryFavorite } from '../category-favorites.js';
import { emptyState, escapeHtml, skeletonCategoryLines, toast } from '../ui.js';
import { scrollBehavior } from '../motion.js';

const COLLAPSED_COUNT = 15;

export function renderCategory(ctx) {
  const page = document.createElement('section');
  page.className = 'category-page';
  // 标记这套 DOM 属于哪一套视图：缓存回来时外壳据此判断能不能复用。
  page.dataset.categoryView = state.categoryView;
  page.innerHTML = '<div id="category-body"></div>';
  const body = page.querySelector('#category-body');

  if (state.categoryView === 'favorites') {
    document.getElementById('view').appendChild(page);
    const repaint = renderFavorites();
    // 从分区页返回时重读一次：期间可能刚加入或取消了常看。
    ctx.setPageActivate(() => {
      if (state.categoryView === 'favorites') repaint();
    });
    return () => ctx.setPageActivate(null);
  }

  // 页面绑定自己的数据槽：在后台时也能继续收数据，切回来直接是这一份。
  const slot = categorySlot();
  let disposed = false;

  async function load() {
    slot.loading = true;
    slot.error = '';
    body.replaceChildren(skeletonCategoryLines());
    const platform = slot.platform;
    try {
      const tree = await api.categories(platform);
      if (disposed) return;
      slot.tree = tree;
      renderTree();
    } catch (error) {
      slot.error = String(error);
      body.replaceChildren(
        emptyState({
          iconName: 'category',
          title: '分类加载失败',
          text: String(error),
          actionLabel: '重新加载',
          onAction: load,
        })
      );
    } finally {
      // 提前返回时也要复位该标志。
      slot.loading = false;
    }
  }

  function renderTree() {
    body.innerHTML = '';
    if (!slot.tree.length) {
      body.appendChild(emptyState({ iconName: 'category', title: '这个平台暂时没有分类', text: '试试切换其他平台。' }));
      return;
    }
    for (const [index, parent] of slot.tree.entries()) {
      const expanded = Boolean(slot.expanded[parent.id]);
      const section = document.createElement('section');
      section.className = 'category-section';
      const title = document.createElement('h2');
      title.className = 'category-title';
      title.textContent = parent.name;
      section.appendChild(title);

      const grid = document.createElement('div');
      grid.className = 'category-grid';
      const children = parent.children || [];
      const visible = expanded ? children : children.slice(0, COLLAPSED_COUNT);
      for (const child of visible) {
        const item = document.createElement('button');
        item.className = 'category-item';
        const pic = categoryImage(child.pic);
        const initial = (child.name || '?').slice(0, 1);
        // 分类名与图标地址来自接口，拼进 innerHTML 前必须转义。
        item.innerHTML = `
          <span class="category-icon">${pic ? `<img src="${escapeHtml(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : escapeHtml(initial)}</span>
          <span class="category-name">${escapeHtml(child.name)}</span>`;
        const image = item.querySelector('.category-icon img');
        if (image) {
          image.addEventListener('error', () => {
            image.remove();
            item.querySelector('.category-icon').textContent = initial;
          }, { once: true });
        }
        item.title = child.name;
        item.addEventListener('click', () => {
          ctx.openCategoryRooms({
            platform: slot.platform,
            parentId: child.parent_id || parent.id,
            subId: child.id,
            name: child.name,
            parentName: parent.name,
          });
        });
        grid.appendChild(item);
      }
      if (children.length > COLLAPSED_COUNT) {
        const more = document.createElement('button');
        more.className = 'category-more';
        more.textContent = expanded ? '收起' : '显示全部';
        more.addEventListener('click', () => {
          slot.expanded[parent.id] = !expanded;
          renderTree();
          if (!expanded) {
            // 展开后把这一节滚到可见区域
            setTimeout(() => title.scrollIntoView({ block: 'start', behavior: scrollBehavior() }), 20);
          }
        });
        grid.appendChild(more);
      }
      section.appendChild(grid);
      body.appendChild(section);
    }
  }

  document.getElementById('view').appendChild(page);
  if (slot.tree.length) {
    slot.loading = false;
    renderTree();
  } else {
    load();
  }

  /// 常看：只存本机的二级分区，卡片点开直接进该分区的直播列表。
  function renderFavorites() {
    let favorites = loadCategoryFavorites();
    function paint() {
      body.replaceChildren();
      if (!favorites.length) {
        body.appendChild(
          emptyState({
            iconName: 'star',
            title: '还没有常看的分区',
            text: '进入某个平台的分类，点分区页右上角的「常看」，常用的分区会集中在这里。',
            actionLabel: '去看平台分类',
            onAction: () => {
              state.categoryView = 'platform';
              ctx.refresh();
            },
          })
        );
        return;
      }
      const grid = document.createElement('div');
      grid.className = 'fav-grid';
      for (const item of favorites) {
        const platformName = PLATFORM_META[item.platform]?.short || item.platform;
        const card = document.createElement('article');
        card.className = 'fav-card';
        card.tabIndex = 0;
        card.innerHTML = `
          <span class="fav-platform">${platformIcon(item.platform, 17)}</span>
          <div class="fav-name">${escapeHtml(item.name)}</div>
          <div class="fav-meta">${escapeHtml(platformName)}${item.parentName ? ` · ${escapeHtml(item.parentName)}` : ''}</div>
          <button class="fav-remove">取消常看</button>`;
        card.addEventListener('click', () => {
          ctx.openCategoryRooms({
            platform: item.platform,
            parentId: item.parentId,
            subId: item.subId,
            name: item.name,
          });
        });
        card.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter') return;
          ctx.openCategoryRooms({
            platform: item.platform,
            parentId: item.parentId,
            subId: item.subId,
            name: item.name,
          });
        });
        card.querySelector('.fav-remove').addEventListener('click', (event) => {
          event.stopPropagation();
          favorites = removeCategoryFavorite(item.platform, item.subId);
          paint();
          toast('已取消常看');
        });
        grid.appendChild(card);
      }
      body.appendChild(grid);
    }
    paint();
    return () => {
      favorites = loadCategoryFavorites();
      paint();
    };
  }

  // 分类页没有滚动联动逻辑，只标记自己被淘汰，回包不再写进来。
  return () => {
    disposed = true;
  };
}
