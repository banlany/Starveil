// 路由表：页面渲染入口、外壳开关、层级与地址名，以及页面缓存键。
import { DETAIL_TITLES, SECTION_PARENT } from '../pages/settings/shared.js';
import { renderHome } from '../pages/home.js';
import { renderCategory } from '../pages/category.js';
import { renderCategoryRooms } from '../pages/category-rooms.js';
import { renderFollow } from '../pages/follow/index.js';
import { renderSearch } from '../pages/search/index.js';
import { renderSettings, useWideSettings } from '../pages/settings.js';
import { renderReportPage } from '../pages/report.js';
import { reportTitle } from '../report/period.js';
import { renderRoom } from '../room/mount.js';

// rail 为函数时按当前参数算，用于设置页：单栏开着分区时收起底栏。
// level 是页面层级：一级页由侧栏进入并互相切换，二级页必须挂在某个一级页下，
// 直播间是第三级、任何页都能进。保留与释放都按层级来，见 app/pager.js。
// title 是层级地址里显示的名字，函数形式按参数算（设置分区、分区列表）。
export const PAGES = {
  home: { render: renderHome, rail: true, topbar: true, search: true, className: '', level: 1, title: '首页' },
  category: { render: renderCategory, rail: true, topbar: true, search: false, className: '', level: 1, title: '分类' },
  follow: { render: renderFollow, rail: true, topbar: false, search: false, className: '', level: 1, title: '关注' },
  settings: {
    render: renderSettings,
    rail: (params) => !params.section || useWideSettings(),
    topbar: false,
    search: false,
    className: '',
    // 分区是二级页，列表本身就是一级页；许可与免责声明挂在「关于」下面，算第三级。
    level: (params) => {
      if (!params.section) return 1;
      return SECTION_PARENT[params.section] ? 3 : 2;
    },
    title: (params) => (params.section ? settingsSectionTitle(params.section) : '我的'),
  },
  categoryRooms: {
    render: renderCategoryRooms,
    rail: false,
    topbar: false,
    search: false,
    className: '',
    level: 2,
    title: (params) => params.name || '分区',
  },
  search: { render: renderSearch, rail: false, topbar: false, search: false, className: '', level: 2, title: '搜索' },
  report: {
    render: renderReportPage,
    rail: false,
    topbar: false,
    search: false,
    className: '',
    level: 2,
    title: (params) => (params?.period ? reportTitle(params.period) : '观看报告'),
  },
  room: { render: renderRoom, rail: false, topbar: false, search: false, className: 'is-room', level: 3, title: '直播间' },
};

/// 页面层级：一级页 1，二级页 2，直播间 3。
export function levelOf(route, params) {
  const level = PAGES[route]?.level;
  return (typeof level === 'function' ? level(params || {}) : Number(level)) || 1;
}

/// 页面在层级地址里的名字。设置分区与分区列表按参数取。
export function titleOf(route, params) {
  const title = PAGES[route]?.title;
  return (typeof title === 'function' ? title(params || {}) : title) || '页面';
}

/// 设置分区的标题，与分区页顶部标题同源。
export function settingsSectionTitle(section) {
  return DETAIL_TITLES[section] || '设置';
}

/// 缓存键：路由 + 平台 + 视图 + 参数；直播间与设置分区不入缓存，返回空串。
/// 设置分区各自带着轮询与局域网广播，离开就该停，所以只保留一级的列表页。
export function cacheKeyOf(route, { platform, categoryView, params } = {}) {
  if (route === 'room') return '';
  if (route === 'report') return '';
  if (route === 'follow') return 'follow';
  if (route === 'settings') return params?.section ? '' : 'settings|list';
  // 分类页的书签与平台分区树是两份内容，各存一份；书签不属于任何平台。
  if (route === 'category') return categoryView === 'favorites' ? 'category|favorites' : `category|${platform}`;
  // 首页按平台各留一份。
  if (route === 'home') return `home|${platform}`;
  // 二级页与搜索按参数区分，参数里带着平台与分区。
  return `${route}|${paramKey(params)}`;
}

/// 参数的稳定文本：键排序后拼接，供缓存键使用。
function paramKey(params) {
  return Object.entries(params || {})
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}:${value}`)
    .join('\u0001');
}
