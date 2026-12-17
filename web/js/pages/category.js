// 分类：书签列表，或一级分区纵向排列、二级分类图标网格。
import { api, categoryImage } from '../data/api/index.js';
import { icon, PLATFORM_META, platformIconHtml } from '../ui/icons.js';
import { categorySlot, state } from '../data/store/index.js';
import { loadCategoryFavorites, removeCategoryFavorite, setCategoryFavoritePics } from '../cards/favorites.js';
import { confirmDialog, createEmptyState, escapeHtml, showToast } from '../ui/components/index.js';
import { fitSkeletons, skeletonCategoryLines } from '../ui/skeleton.js';
import { scrollBehavior } from '../core/motion.js';

const COLLAPSED_COUNT = 15;

export function renderCategory(ctx) {
  const page = document.createElement('section');
  page.className = 'category-page';
  page.innerHTML = '<div id="category-body"></div>';
  const body = page.querySelector('#category-body');

  if (state.categoryView === 'favorites') {
    document.getElementById('view').appendChild(page);
    const repaint = renderFavorites();
    // 从分区页返回时重读一次：期间可能刚加入或取消了书签。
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
    const skeleton = skeletonCategoryLines();
    body.replaceChildren(skeleton);
    fitSkeletons(skeleton);
    const platform = slot.platform;
    try {
      const tree = await api.categories(platform);
      if (disposed) return;
      slot.tree = tree;
      renderTree();
    } catch (error) {
      slot.error = String(error);
      body.replaceChildren(
        createEmptyState({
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
      body.appendChild(createEmptyState({ iconName: 'category', title: '这个平台暂时没有分类', text: '试试切换其他平台。' }));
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
            pic: child.pic || '',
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
            // 重画后旧标题节点已脱离文档，取新树里同位的那节标题再滚到可见区域。
            const nextTitle = body.querySelectorAll('.category-title')[index];
            setTimeout(() => nextTitle?.scrollIntoView({ block: 'start', behavior: scrollBehavior() }), 20);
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

  /// 书签：只存本机的二级分区，卡片点开直接进该分区的直播列表。
  function renderFavorites() {
    let favorites = loadCategoryFavorites();
    function paint() {
      body.replaceChildren();
      if (!favorites.length) {
        body.appendChild(
          createEmptyState({
            iconName: 'bookmark',
            title: '还没有书签',
            text: '进入某个平台的分类，点分区页右上角的书签图标，常用的分区会集中在这里。',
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
        const pic = categoryImage(item.pic || '');
        const initial = (item.name || '?').slice(0, 1);
        const card = document.createElement('article');
        card.className = 'fav-card';
        card.tabIndex = 0;
        card.innerHTML = `
          <div class="fav-main">
            <div class="fav-name">${escapeHtml(item.name)}</div>
            <div class="fav-meta">${platformIconHtml(item.platform, 13)}<span>${escapeHtml(platformName)}${item.parentName ? ` · ${escapeHtml(item.parentName)}` : ''}</span></div>
            <button class="fav-remove">取消书签</button>
          </div>
          <span class="fav-icon">${pic ? `<img src="${escapeHtml(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : escapeHtml(initial)}</span>`;
        const image = card.querySelector('.fav-icon img');
        if (image) {
          image.addEventListener('error', () => {
            card.querySelector('.fav-icon').textContent = initial;
          }, { once: true });
        }
        const open = () => {
          ctx.openCategoryRooms({
            platform: item.platform,
            parentId: item.parentId,
            subId: item.subId,
            name: item.name,
            pic: item.pic || '',
          });
        };
        card.addEventListener('click', open);
        card.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter') return;
          open();
        });
        card.querySelector('.fav-remove').addEventListener('click', async (event) => {
          event.stopPropagation();
          // 书签是用户自己攒的入口，误点一下就没了的代价比多一次确认高。
          const ok = await confirmDialog({
            title: '取消书签',
            text: `把「${item.name}」从书签里移除？之后可以在该分区的右上角重新加入。`,
            okLabel: '取消书签',
            danger: true,
          });
          if (!ok) return;
          favorites = removeCategoryFavorite(item.platform, item.subId);
          paint();
          showToast('已取消书签');
        });
        grid.appendChild(card);
      }
      body.appendChild(grid);
      // 老条目没存分区图标：从该平台的分类树补一次，写回本地记录后重画。
      void backfillPics();
    }

    async function backfillPics() {
      const missing = favorites.filter((item) => !item.pic);
      if (!missing.length) return;
      const patches = [];
      for (const platform of new Set(missing.map((item) => item.platform))) {
        const slot = categorySlot(platform);
        let tree = slot.tree;
        if (!tree?.length) {
          if (slot.loading) continue;
          slot.loading = true;
          try {
            tree = await api.categories(platform);
            slot.tree = tree;
          } catch {
            tree = [];
          } finally {
            slot.loading = false;
          }
        }
        const index = new Map();
        for (const parent of tree) {
          for (const child of parent.children || []) index.set(String(child.id), child);
        }
        for (const item of missing) {
          if (item.platform !== platform) continue;
          const pic = index.get(String(item.subId))?.pic;
          if (pic) patches.push({ platform, subId: item.subId, pic });
        }
      }
      if (!patches.length || !body.isConnected) return;
      if (!setCategoryFavoritePics(patches)) return;
      favorites = loadCategoryFavorites();
      paint();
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
