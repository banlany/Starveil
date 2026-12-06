// 分类「常看」：平台下的具体二级分区，只存本机。
const FAVORITES_KEY = 'simple-live.category-favorites.v1';
/// 上限：常看页是网格，留够用又不至于无限增长。
const MAX_FAVORITES = 120;

export function loadCategoryFavorites() {
  try {
    const list = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    return Array.isArray(list) ? list.filter((item) => item && item.platform && item.subId) : [];
  } catch {
    return [];
  }
}

function saveCategoryFavorites(list) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(list.slice(0, MAX_FAVORITES)));
  } catch {
    // 存储写满时放弃这一次。
  }
  return list;
}

function sameItem(item, platform, subId) {
  return item.platform === platform && String(item.subId) === String(subId);
}

export function isCategoryFavorite(platform, subId) {
  if (!platform || !subId) return false;
  return loadCategoryFavorites().some((item) => sameItem(item, platform, subId));
}

/// 加入或移除；返回加入后的状态。
export function toggleCategoryFavorite({ platform, parentId, subId, name, parentName }) {
  if (!platform || !subId) return false;
  const list = loadCategoryFavorites();
  const index = list.findIndex((item) => sameItem(item, platform, subId));
  if (index >= 0) {
    list.splice(index, 1);
    saveCategoryFavorites(list);
    return false;
  }
  list.unshift({
    platform,
    parentId: parentId || '',
    subId: String(subId),
    name: name || '未命名分区',
    parentName: parentName || '',
    addedAt: Date.now(),
  });
  saveCategoryFavorites(list);
  return true;
}

export function removeCategoryFavorite(platform, subId) {
  const list = loadCategoryFavorites().filter((item) => !sameItem(item, platform, subId));
  saveCategoryFavorites(list);
  return list;
}
