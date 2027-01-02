// 设置：一级列表 + 二级详情。分区内容在 settings/ 与 sync/ui.js。
import { DETAIL_TITLES, SECTION_PARENT, SETTINGS_GROUPS, createActionRow, escapeHtml, icon, openSection, setWideSectionSelector } from './settings/shared.js';
import { isPortraitLayout } from '../core/layout.js';
import { paintHistory } from './settings/history.js';
import { paintStorage } from './settings/storage.js';
import { paintBlocked } from './settings/blocked.js';
import { paintLink } from './settings/link.js';
import { paintAbout, paintDisclaimer, paintLicenses } from './settings/about.js';
import { paintAccount } from './settings/account.js';
import { paintSync, stopLanSync } from '../sync/ui.js';
import { buildRow } from './settings/rows.js';
import { detailSections } from './settings/sections.js';


/// 横屏（桌面宽屏、手机横屏）用左导航 + 右内容两栏；竖屏（含桌面窄窗）保留列表进二级页。
export function useWideSettings() {
  return !isPortraitLayout();
}

// 两栏模式下当前选中的分区，由 renderSettingsWide 赋值。
let wideSelect = null;
// 两栏布局记住上次看的分区，重绘后回到原处。
let wideKey = 'appearance';

/// 分区 -> 上一级分区。许可与免责声明归在「关于」下，其余回列表。
function parentSection(section) {
  return SECTION_PARENT[section] || '';
}

export function renderSettings(ctx, params = {}) {
  const section = params.section || '';
  if (useWideSettings()) return renderSettingsWide(ctx, section || wideKey);
  // 竖屏没有两栏；缓存的宽屏页未释放时仍挂着切换句柄，进分区前先清掉。
  setWideSectionSelector(null);
  if (section) return renderSettingsSection(ctx, section);
  return renderSettingsList(ctx);
}

function renderSettingsList(ctx) {
  const page = document.createElement('section');
  page.className = 'settings-page';
  page.innerHTML = `
    <div class="settings-shell">
      <div class="profile-row" id="profile-row">
        <div class="profile-logo"><img src="assets/logo.png" alt="Starveil" /></div>
        <div class="profile-text">
          <h2>Starveil</h2>
          <p>把喜欢的直播，放在同一幕</p>
        </div>
        <span class="chev">${icon('chevron', 18)}</span>
      </div>
      <div class="settings-list" id="settings-list"></div>
    </div>`;
  const list = page.querySelector('#settings-list');
  for (const group of SETTINGS_GROUPS) {
    const label = document.createElement('div');
    label.className = 'settings-group-label';
    label.textContent = group.label;
    list.appendChild(label);
    // 与二级页同一套行结构：一组一张卡，行与行之间用分隔线，整行可点。
    const box = document.createElement('div');
    box.className = 'settings-group';
    for (const item of group.items) {
      box.appendChild(
        createActionRow({ icon: item.icon, title: item.label, onClick: () => openSection(item.key, ctx) }, ctx, () => {})
      );
    }
    list.appendChild(box);
  }
  page.querySelector('#profile-row').addEventListener('click', () => openSection('about', ctx));
  document.getElementById('view').appendChild(page);
  return () => {};
}

/// 两栏布局：左栏分区导航常驻，右栏直接显示二级内容。
function renderSettingsWide(ctx, initialKey) {
  const startKey = DETAIL_TITLES[initialKey] ? initialKey : 'appearance';
  wideKey = startKey;
  const page = document.createElement('section');
  page.className = 'settings-page is-pane';
  page.innerHTML = `
    <div class="settings-frame">
      <aside class="settings-side">
        <nav class="side-nav" id="side-nav"></nav>
      </aside>
      <div class="settings-pane" id="settings-pane">
        <header class="pane-head">
          <div class="pane-head-inner">
            <button class="icon-btn back-btn is-hidden" id="pane-back" title="返回">${icon('back', 18)}</button>
            <h1 id="pane-title"></h1>
          </div>
        </header>
        <div class="settings-content" id="pane-content"></div>
      </div>
    </div>`;
  const nav = page.querySelector('#side-nav');
  const pane = page.querySelector('#settings-pane');
  const content = page.querySelector('#pane-content');
  const title = page.querySelector('#pane-title');
  // 许可、免责声明挂在「关于」下，两栏里回父分区靠这里的返回箭头。
  const paneBack = page.querySelector('#pane-back');
  paneBack.addEventListener('click', () => {
    const parent = parentSection(wideKey);
    if (parent) select(parent);
  });

  for (const group of SETTINGS_GROUPS) {
    const label = document.createElement('div');
    label.className = 'side-group';
    label.textContent = group.label;
    nav.appendChild(label);
    for (const item of group.items) {
      const button = document.createElement('button');
      button.className = 'side-item';
      button.dataset.key = item.key;
      button.innerHTML = `<span class="side-icon">${icon(item.icon, 20)}</span><span class="side-label">${escapeHtml(item.label)}</span>`;
      button.addEventListener('click', () => select(item.key));
      nav.appendChild(button);
    }
  }

  // 各分区各自的滚动位置：从子分区退回父分区时放回去。
  const paneScroll = new Map();

  function select(key, syncParams = true) {
    // 换分区回到顶部；同一分区重绘（改选项）由 paintDetail 保持原位。
    const previous = content.dataset.key;
    const switching = previous !== key;
    wideKey = key;
    const navKey = parentSection(key);
    for (const button of nav.querySelectorAll('.side-item')) {
      const on = button.dataset.key === (navKey || key);
      button.classList.toggle('active', on);
      if (on) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    // 分区带父级时给一个返回箭头，两栏里也能回到上一级。
    paneBack.classList.toggle('is-hidden', !navKey);
    // 参数跟着走：转成单栏时还停在这个分区。
    if (syncParams && ctx.params().section !== key) ctx.patchParams({ section: key });
    title.textContent = DETAIL_TITLES[key] || '设置';
    content.dataset.key = key;
    if (switching) {
      if (previous) paneScroll.set(previous, pane.scrollTop);
      // 从导航切进来的分区从顶部看起，起点就是 0；退回父分区时不覆盖父分区的位置。
      if (previous && parentSection(previous) !== key) paneScroll.set(key, 0);
      pane.scrollTop = 0;
    }
    paintDetail(key, content, ctx, pane);
    // 进入子分区再退回时，父分区回到离开时的位置；其余切换留在顶部。
    // 位置要等内容生成后设，子分区比父分区矮时提前设会被夹到可用高度。
    if (switching && previous && parentSection(previous) === key) {
      const target = paneScroll.get(key) || 0;
      requestAnimationFrame(() => {
        if (content.dataset.key === key) pane.scrollTop = target;
      });
    }
  }

  wideSelect = select;
  setWideSectionSelector(select);
  document.getElementById('view').appendChild(page);
  select(startKey, false);

  // 雪白的实际色值随明暗档变化，切换后需重绘色块。
  const onTheme = () => {
    if (wideKey === 'appearance') select(wideKey);
  };
  window.addEventListener('starveil:theme', onTheme);
  return () => {
    window.removeEventListener('starveil:theme', onTheme);
    if (wideSelect === select) {
      wideSelect = null;
      setWideSectionSelector(null);
    }
    stopLanSync();
  };
}

/// 单栏下的分区页：只有内容，顶部返回栏由外壳按 header 描述绘制。
function renderSettingsSection(ctx, key) {
  const page = document.createElement('section');
  page.className = 'subpage detail-page';
  page.innerHTML = '<div class="settings-content" id="detail-content"></div>';
  const content = page.querySelector('#detail-content');
  const view = document.getElementById('view');

  const paint = () => paintDetail(key, content, ctx, view);

  view.appendChild(page);
  paint();
  // 雪白的实际色值随明暗档变化，切换后需重绘色块。
  const onTheme = () => {
    if (key === 'appearance') paint();
  };
  window.addEventListener('starveil:theme', onTheme);
  return {
    header: { title: DETAIL_TITLES[key] || '设置' },
    // 局域网轮询跟随页面生命周期，离页即停。
    cleanup: () => {
      window.removeEventListener('starveil:theme', onTheme);
      stopLanSync();
    },
  };
}

/// 画一个二级分区的内容；scroller 是当前滚动容器，重绘后保持位置。
function paintDetail(key, content, ctx, scroller) {
  // 切到别的分区就停掉轮询与局域网服务，避免继续发布数据或把确认框弹到别的分区上。
  if (key !== 'sync') stopLanSync();
  const scrollTop = scroller ? scroller.scrollTop : 0;
  content.dataset.key = key;
  content.innerHTML = '';
  const repaint = () => {
    // 内容容器是复用的：异步操作（换皮肤）回来时分区可能已经切走，不能再画回去。
    if (content.dataset.key !== key) return;
    paintDetail(key, content, ctx, scroller);
  };
  const done = () => {
    if (scroller) scroller.scrollTop = scrollTop;
  };
  if (key === 'history') {
    paintHistory(content, ctx);
    return done();
  }
  if (key === 'blocked') {
    paintBlocked(content, ctx);
    return done();
  }
  if (key === 'storage') {
    paintStorage(content, ctx);
    return done();
  }
  if (key === 'sync') {
    paintSync(content, ctx, repaint);
    return done();
  }
  if (key === 'link') {
    paintLink(content, ctx);
    return done();
  }
  if (key === 'about') {
    paintAbout(content, ctx);
    return done();
  }
  if (key === 'licenses') {
    paintLicenses(content, ctx);
    return done();
  }
  if (key === 'disclaimer') {
    paintDisclaimer(content, ctx, repaint);
    return done();
  }
  if (key === 'account') {
    paintAccount(content, ctx);
    return done();
  }
  const sections = detailSections(key, ctx, repaint);
  for (const section of sections) {
    if (section.label) {
      const label = document.createElement('div');
      label.className = 'settings-group-label';
      label.textContent = section.label;
      content.appendChild(label);
    }
    if (section.node) {
      content.appendChild(section.node);
      continue;
    }
    const group = document.createElement('div');
    group.className = 'settings-group';
    for (const row of section.rows || []) group.appendChild(buildRow(row, repaint, ctx));
    content.appendChild(group);
  }
  if (sections.note) {
    const note = document.createElement('p');
    note.className = 'settings-note';
    note.textContent = sections.note;
    content.appendChild(note);
  }
  done();
}

// ---------------------------------------------------------------- 行构建
