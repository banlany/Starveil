// 平台标签条与顶栏下划线：渲染标签、同步选中态、滑动中的进度插值与收尾。

import { ALL_PLATFORMS, ENABLED_PLATFORMS } from '../../data/api/index.js';
import { state } from '../../data/store/index.js';
import { IS_MOBILE } from '../../core/platform.js';
import { scrollBehavior } from '../../core/motion.js';
import { PLATFORM_META } from '../../ui/icons.js';
import { escapeHtml } from '../../ui/components/index.js';
import { createNavUnderline } from '../../ui/controls/index.js';
import { FAVORITES_SLOT } from '../../ui/page-slide.js';
import { activeSlot } from './slide.js';

const topbar = document.getElementById('topbar');
const platformTabs = document.getElementById('platform-tabs');
const favoritesButton = document.getElementById('topbar-favorites');

/// 顶栏下划线：书签固定在左侧，色条挂在顶栏上，两者之间可以滑动。
export const navUnderline = createNavUnderline(topbar);

// 标签的落点由入口注入：标签条不反向 import 入口，避免循环依赖。
let pickTab = () => {};

/// 装配标签条：接上点击动作后铺一次标签。
export function initTabs({ onPick } = {}) {
  if (typeof onPick === 'function') pickTab = onPick;
  renderPlatformTabs();
}

/// 标签条的滚动位置：让目标标签尽量居中，两端夹住。
function tabScrollFor(tab) {
  const max = Math.max(0, platformTabs.scrollWidth - platformTabs.clientWidth);
  const center = tab.offsetLeft + tab.offsetWidth / 2 - platformTabs.clientWidth / 2;
  return Math.max(0, Math.min(center, max));
}

/// 槽位对应的标签元素：书签是顶栏左侧固定的按钮，其余是平台标签。
function slotElement(slot) {
  return slot === FAVORITES_SLOT ? favoritesButton : platformTabElement(slot);
}

function platformTabElement(platform) {
  return platformTabs.querySelector(`.nav-tab[data-platform="${platform}"]`);
}

/// 滑动中让标签条跟上页面进度：色条在两标签之间插值，文字颜色按进度混合，
/// 窄屏溢出时把目标标签一并滚进视野。ms 为 0 时跟手不补过渡，与页面位移同步。
let tabScrollFrom = 0;
export function syncTabProgress(progress, ms, slot) {
  const from = slotElement(activeSlot());
  const to = slotElement(slot);
  if (!from || !to) return;
  if (!ms && progress === 0) tabScrollFrom = platformTabs.scrollLeft;
  navUnderline.slide(progress, from, to, ms);
  if (progress === 0 && ms) {
    // 没滑过去：标签条滚回起步位置。
    platformTabs.scrollTo({ left: tabScrollFrom, behavior: scrollBehavior() });
  } else {
    platformTabs.scrollLeft = tabScrollFrom + (tabScrollFor(to) - tabScrollFrom) * progress;
  }
  const leaving = Math.round((1 - progress) * 100);
  from.style.color = leaving === 100 ? '' : `color-mix(in srgb, var(--accent) ${leaving}%, var(--muted))`;
  to.style.color = `color-mix(in srgb, var(--accent) ${Math.round(progress * 100)}%, var(--muted))`;
}

/// 滑动层收起：交还过渡与文字颜色，位置留给 syncPlatformTabs 重设。
export function endTabSlide() {
  navUnderline.release();
  for (const tab of platformTabs.querySelectorAll('.nav-tab')) tab.style.color = '';
  if (favoritesButton) favoritesButton.style.color = '';
}

/// 顶栏分隔线的位置：标签条在顶栏两侧的留白写进 `--tabs-inset`，两侧的线各自再让出 8px。
function syncTabsInset() {
  const box = platformTabs.getBoundingClientRect();
  const bar = topbar.getBoundingClientRect();
  if (!box.width || !bar.width) return;
  topbar.style.setProperty('--tabs-inset', `${Math.round(box.left - bar.left)}px`);
  topbar.classList.add('has-tabs-inset');
}

export function syncPlatformTabs() {
  syncTabsInset();
  // 分类页停在书签时平台标签都不选中，色条落在书签下面。
  const favoritesMode = state.page === 'category' && state.categoryView === 'favorites';
  let active = null;
  for (const tab of platformTabs.querySelectorAll('.nav-tab')) {
    const current = !favoritesMode && tab.dataset.platform === state.platform;
    tab.classList.toggle('active', current);
    tab.setAttribute('aria-selected', String(current));
    if (current) active = tab;
  }
  // 切页后把当前标签滚入视野（移动端标签条可横向滚动）。
  if (IS_MOBILE) active?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: scrollBehavior() });
  syncFavoritesTab(favoritesMode);
  navUnderline.place(active || (favoritesMode ? favoritesButton : null));
}

/// 分类页顶栏左侧固定的书签页，不参与平台标签的横向滚动。
function syncFavoritesTab(active) {
  const show = state.page === 'category';
  topbar.classList.toggle('has-favorites', show);
  if (!favoritesButton) return;
  favoritesButton.hidden = !show;
  // 隐藏时也要清掉选中态：下划线按 `.nav-tab.active` 找页签，留着的书签会抢走定位。
  const on = show && Boolean(active);
  favoritesButton.classList.toggle('active', on);
  favoritesButton.setAttribute('aria-selected', String(on));
}

function renderPlatformTabs() {
  platformTabs.innerHTML = ALL_PLATFORMS.map((platform) => {
    const envEnabled = ENABLED_PLATFORMS.includes(platform);
    const active = platform === state.platform;
    const meta = PLATFORM_META[platform];
    const label = meta.tab || meta.name;
    // 平台标签只放文字。
    return `<button class="nav-tab${active ? ' active' : ''}${envEnabled ? '' : ' is-disabled'}" data-platform="${platform}" role="tab" aria-selected="${active}" title="${escapeHtml(meta.name)}${envEnabled ? '' : '（即将支持）'}"><span>${escapeHtml(label)}</span></button>`;
  }).join('');
  for (const tab of platformTabs.querySelectorAll('.nav-tab')) {
    tab.addEventListener('click', () => pickTab(tab.dataset.platform));
  }
}
