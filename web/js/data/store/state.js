// 会话状态：结构在这里定义，落盘数据由 index.js 的 hydrate() 在加载末尾填入。
// 只放运行时状态，读写存储的接口在 settings.js / follow.js / history.js / search.js。

export const state = {
  page: 'home',
  platform: 'bilibili',
  previous: null,
  detailKey: null,
  // 每个平台各留一份列表数据：切平台、进出二级页都不清空，切回来内容还在。
  homes: {},
  categories: {},
  // platform 为 'all' 时同时搜所有平台的直播间与主播。
  search: { keyword: '', mode: 'room', platform: 'all', results: [], anchors: [], loading: false, error: '', recent: [] },
  room: null,
  // 关注页筛选条件：标签 + 状态/平台 + 关键词。
  followFilter: { status: 'all', platforms: [], tags: [], keyword: '' },
  followView: 'grid',
  // 分类页视图：favorites 书签 / platform 平台分类树。
  categoryView: 'favorites',
  history: [],
  // 设置对象：hydrate() 之前为空，读设置一律走 getSetting() 或在 hydrate 之后。
  settings: {},
  unlistenDanmaku: null,
  unlistenDanmakuStatus: null,
};

/// 一次填入全部落盘数据：设置、观看记录、搜索历史。
export function hydrate({ settings, history, search }) {
  state.settings = settings;
  state.history = history;
  state.search.recent = search;
}

/// 某个平台的首页数据槽（没有就新建）。
export function homeSlot(platform = state.platform) {
  if (!state.homes[platform]) {
    state.homes[platform] = { platform, items: [], page: 0, loading: false, done: false, error: '', loadedAt: 0 };
  }
  return state.homes[platform];
}

/// 某个平台的分类数据槽（没有就新建）。
export function categorySlot(platform = state.platform) {
  if (!state.categories[platform]) {
    state.categories[platform] = { platform, tree: [], expanded: {}, loading: false, error: '' };
  }
  return state.categories[platform];
}

/// 清掉搜索页的临时结果：切平台与释放搜索页时都调它。
export function resetSearchState() {
  state.search.results = [];
  state.search.keyword = '';
}

