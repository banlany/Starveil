// 分类「书签」：平台下的具体二级分区，只存本机。
const FAVORITES_KEY = 'simple-live.category-favorites.v1';
/// 上限：书签页是网格，留够用又不至于无限增长。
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

/// 加入或移除；返回加入后的状态。`pic` 是平台返回的分区图标，用于书签卡片。
export function toggleCategoryFavorite({ platform, parentId, subId, name, parentName, pic }) {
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
    pic: pic || '',
    addedAt: Date.now(),
  });
  saveCategoryFavorites(list);
  return true;
}

/// 补上缺失的分区图标：按平台 + 分区匹配，只写空的那个字段。
export function setCategoryFavoritePics(patches) {
  if (!patches?.length) return false;
  const list = loadCategoryFavorites();
  let changed = false;
  for (const item of list) {
    if (item.pic) continue;
    const hit = patches.find((patch) => sameItem(item, patch.platform, patch.subId));
    if (!hit?.pic) continue;
    item.pic = hit.pic;
    changed = true;
  }
  if (changed) saveCategoryFavorites(list);
  return changed;
}

/// 同步包合并：按平台 + 分区去重，本机没有的补进来，已有的只补空缺字段。
/// `replace` 为 true 时以空表为底，等于用包里的书签整份替换本机那份。
export function mergeCategoryFavorites(incoming, options = {}) {
  if (!Array.isArray(incoming)) return 0;
  const replace = options.replace === true;
  const list = replace ? [] : loadCategoryFavorites();
  const index = new Map(list.map((item) => [`${item.platform}|${item.subId}`, item]));
  let count = 0;
  for (const item of incoming) {
    const platform = String(item?.platform || '');
    const subId = String(item?.subId ?? '');
    if (!platform || !subId) continue;
    count += 1;
    const key = `${platform}|${subId}`;
    const base = index.get(key);
    if (base) {
      if (!base.pic && item.pic) base.pic = String(item.pic);
      if (!base.parentName && item.parentName) base.parentName = String(item.parentName);
      continue;
    }
    index.set(key, {
      platform,
      parentId: String(item.parentId || ''),
      subId,
      name: String(item.name || '未命名分区'),
      parentName: String(item.parentName || ''),
      pic: String(item.pic || ''),
      addedAt: Number(item.addedAt) || Date.now(),
    });
  }
  if (count || replace) saveCategoryFavorites([...index.values()]);
  return count;
}

export function removeCategoryFavorite(platform, subId) {
  const list = loadCategoryFavorites().filter((item) => !sameItem(item, platform, subId));
  saveCategoryFavorites(list);
  return list;
}
