// 设置：一级列表 + 二级详情。分区内容在 settings/ 与 sync/ui.js。
import {
  SETTINGS_GROUPS,
  SECTION_PARENT,
  DETAIL_TITLES,
  PERF_MAP,
  RENDERER_MAP,
  FPS_MAP,
  TEX_CACHE_MAP,
  presetRow,
  normalizeHex,
  pickJsonFile,
  api,
  listFonts,
  applySkin,
  applyTheme,
  currentAccentValue,
  currentSkin,
  getSetting,
  setAccent,
  setOverride,
  setSetting,
  skinAccentValue,
  state,
  icon,
  PLATFORM_META,
  SKINS,
  accentForMode,
  skinAccents,
  skinAllowsAccent,
  skinAllowsFont,
  skinAllowsOverrides,
  skinModes,
  DEFAULT_SKIN_ID,
  OVERRIDE_GROUPS,
  formatOverride,
  installSkinPack,
  removeSkinPack,
  templatePack,
  DANMAKU_PRESETS,
  BUFFER_PRESETS,
  IS_MOBILE,
  openFontPicker,
  openSection,
  setWideSectionSelector,
  fontLabelOf,
  bindActionRow,
  confirmDialog,
  escapeHtml,
  DANMAKU_SPEED_OPTIONS,
  openMenu,
  promptDialog,
  saveJsonFile,
  toast,
} from './settings/shared.js';
import { SCALE_MODES, objectFitFor } from '../room/config.js';
import { blockKeywordsOf, openBlockKeywordsDialog } from '../block-keywords.js';
import { paintHistory } from './settings/history.js';
import { paintBlocked } from './settings/blocked.js';
import { paintLink } from './settings/link.js';
import { paintAbout, paintLicenses, paintDisclaimer } from './settings/about.js';
import { paintAccount } from './settings/account.js';
import { paintSync, stopLanSync } from '../sync/ui.js';
import { dropAllPages, pageCount, sweepPages, keepTime } from '../page-cache.js';
import { applyCustomTitlebar } from '../titlebar.js';
import { REPEAT_KEYS, applyRepeatSwitch } from '../danmaku/repeat.js';


/// 宽屏（桌面、移动端横屏）用左导航 + 右内容两栏；移动端竖屏保留列表进二级页。
export function useWideSettings() {
  return !IS_MOBILE || window.matchMedia('(orientation: landscape)').matches;
}

// 两栏模式下当前选中的分区，由 renderSettingsWide 赋值。
let wideSelect = null;
// 两栏布局记住上次看的分区，重绘后回到原处。
let wideKey = 'appearance';

/// 分区 -> 上一级分区。许可与免责声明归在「关于」下，其余回列表。
function parentSection(section) {
  return SECTION_PARENT[section] || '';
}

/// 单栏且开着分区时，返回箭头回到上一级。
export function settingsHasUp(params = {}) {
  return Boolean(params.section) && !useWideSettings();
}

export function settingsUp(ctx, params = {}) {
  const parent = parentSection(params.section);
  ctx.go('settings', parent ? { section: parent } : {}, { replace: true });
  return true;
}

export function renderSettings(ctx, params = {}) {
  const section = params.section || '';
  if (useWideSettings()) return renderSettingsWide(ctx, section || wideKey);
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
    for (const item of group.items) {
      const row = document.createElement('button');
      row.className = 'settings-item';
      row.innerHTML = `
      <span class="item-icon">${icon(item.icon, 22)}</span>
      <span class="item-label">${escapeHtml(item.label)}</span>
      <span class="chev">${icon('chevron', 17)}</span>`;
      row.addEventListener('click', () => openSection(item.key, ctx));
      list.appendChild(row);
    }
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
          <button class="icon-btn back-btn is-hidden" id="pane-back" title="返回">${icon('back', 18)}</button>
          <h1 id="pane-title"></h1>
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

  function select(key, syncParams = true) {
    // 换分区回到顶部；同一分区重绘（改选项）由 paintDetail 保持原位。
    const switching = content.dataset.key !== key;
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
    if (switching) pane.scrollTop = 0;
    paintDetail(key, content, ctx, pane);
  }

  wideSelect = select;
  setWideSectionSelector(select);
  document.getElementById('view').appendChild(page);
  select(startKey, false);

  // 雪白的实际色值随明暗档变化，切换后需重绘色块。
  const onTheme = () => {
    if (wideKey === 'appearance') select(wideKey);
  };
  window.addEventListener('simple-live:theme', onTheme);
  return () => {
    window.removeEventListener('simple-live:theme', onTheme);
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
  window.addEventListener('simple-live:theme', onTheme);
  return {
    header: { title: DETAIL_TITLES[key] || '设置' },
    // 局域网轮询跟随页面生命周期，离页即停。
    cleanup: () => {
      window.removeEventListener('simple-live:theme', onTheme);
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

/// 当前生效的明暗档，读 <html data-theme>。
function currentMode() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/// 覆盖项初值：阶梯变量的值是 calc() 文本，借探针元素取浏览器算出的长度或时长。
let overrideProbe = null;

function computedOverrideValue(item) {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(item.key).trim();
  const direct = Number.parseFloat(raw);
  if (Number.isFinite(direct)) return direct;
  if (!overrideProbe) {
    overrideProbe = document.createElement('div');
    document.body.appendChild(overrideProbe);
  }
  overrideProbe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
  const prop = item.unit === 's' ? 'transitionDuration' : 'width';
  overrideProbe.style[prop] = `var(${item.key})`;
  const value = Number.parseFloat(getComputedStyle(overrideProbe)[prop]);
  return Number.isFinite(value) ? value : item.min;
}

function buildRow(config, repaint, ctx) {
  if (config.type === 'skin') {
    // 皮肤清单来自 js/theme/registry.js，这里不维护第二份。
    const wrap = document.createElement('div');
    wrap.className = 'skin-picker';
    const grid = document.createElement('div');
    grid.className = 'skin-grid';
    const active = currentSkin().id;
    for (const skin of SKINS) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `skin-card${skin.id === active ? ' is-active' : ''}`;
      card.setAttribute('aria-pressed', String(skin.id === active));
      // 色点：每套皮肤显示它自己记着的主题色，没选过就是这套皮肤的默认色。
      const modes = skinModes(skin.id);
      const dot = accentForMode(skin.id, skinAccentValue(skin.id), currentMode());
      card.innerHTML = `
        <span class="skin-dot" style="background:${escapeHtml(dot)}" aria-hidden="true"></span>
        <span class="skin-text">
          <b>${escapeHtml(skin.name)}</b>
          <small>${escapeHtml(skin.desc || '')}</small>
          <em>${skin.base ? `皮肤包 · 基底 ${escapeHtml(skin.base)} · ` : ''}${modes.length > 1 ? '深色 / 浅色' : modes[0] === 'light' ? '仅浅色' : '仅深色'}</em>
        </span>
        ${skin.id === active ? `<span class="skin-check">${icon('check', 15)}</span>` : ''}`;
      card.addEventListener('click', async () => {
        if (currentSkin().id === skin.id) return;
        await applySkin(skin.id);
        repaint();
      });
      grid.appendChild(card);
    }
    wrap.appendChild(grid);
    if (SKINS.length < 2) {
      const note = document.createElement('p');
      note.className = 'skin-picker-note';
      note.textContent = '更多皮肤还在做。做好之后会直接出现在这里，不用更新这一版。';
      wrap.appendChild(note);
    }
    return wrap;
  }

  if (config.type === 'radioGroup') {
    const fragment = document.createDocumentFragment();
    for (const option of config.options) {
      const row = document.createElement('div');
      // 皮肤只支持一档时，这一行只做展示：点击会覆盖用户存着的明暗偏好。
      const locked = Boolean(config.lockedValue);
      row.className = `setting-row${locked ? '' : ' clickable'}`;
      const checked = locked ? option.value === config.lockedValue : getSetting(config.key) === option.value;
      row.innerHTML = `
        <span class="radio${checked ? ' checked' : ''}"></span>
        <div class="setting-info"><div class="setting-title">${escapeHtml(option.label)}</div>${option.desc ? `<div class="setting-desc">${escapeHtml(option.desc)}</div>` : ''}</div>`;
      if (!locked) {
        row.addEventListener('click', () => {
          setSetting(config.key, option.value);
          if (config.onChange) config.onChange(option.value);
          repaint();
        });
      }
      fragment.appendChild(row);
    }
    return fragment;
  }

  const row = document.createElement('div');
  row.className = 'setting-row';
  const info = document.createElement('div');
  info.className = 'setting-info';
  info.innerHTML = `<div class="setting-title">${config.icon ? `<span class="row-icon">${icon(config.icon, 20)}</span>` : ''}${escapeHtml(config.title)}${config.tag ? `<span class="tag">${escapeHtml(config.tag)}</span>` : ''}</div>${config.desc ? `<div class="setting-desc">${escapeHtml(config.desc)}</div>` : ''}`;
  row.appendChild(info);

  const control = document.createElement('div');
  control.className = 'setting-control';
  row.appendChild(control);

  if (config.type === 'override') {
    const item = config.item;
    const stored = getSetting('appearance.overrides', {})?.[item.key];
    const start = computedOverrideValue(item);
    const wrap = document.createElement('div');
    wrap.className = 'override-control';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'override-slider';
    slider.min = String(item.min);
    slider.max = String(item.max);
    slider.step = String(item.step);
    slider.value = String(stored ? Number.parseFloat(stored) : start);
    slider.setAttribute('aria-label', item.label);
    const value = document.createElement('span');
    value.className = 'override-value';
    value.textContent = stored || formatOverride(item, start);
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'override-reset';
    reset.title = '恢复皮肤默认';
    reset.innerHTML = icon('refresh', 14);
    reset.hidden = !stored;
    slider.addEventListener('input', () => {
      const text = formatOverride(item, Number(slider.value));
      value.textContent = text;
      document.documentElement.style.setProperty(item.key, text);
    });
    slider.addEventListener('change', () => {
      setOverride(item.key, formatOverride(item, Number(slider.value)));
    });
    reset.addEventListener('click', () => setOverride(item.key, null));
    wrap.append(slider, value, reset);
    control.appendChild(wrap);
  } else if (config.type === 'switch') {
    const button = document.createElement('button');
    button.className = 'switch';
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-checked', String(Boolean(getSetting(config.key))));
    // 互斥的另一项开启时这一项不可选。
    if (config.disabled) {
      button.disabled = true;
      row.classList.add('is-disabled');
    }
    button.addEventListener('click', async () => {
      const next = !getSetting(config.key);
      // 打开前要交代后果的开关：取消就保持原状，也不落盘。
      if (next && config.confirm) {
        const ok = await confirmDialog(config.confirm);
        if (!ok) return;
      }
      // 重复合并与重复过滤要成对写入，直接 setSetting 会留下两个都开的状态。
      if (REPEAT_KEYS.has(config.key)) applyRepeatSwitch(config.key, next);
      else setSetting(config.key, next);
      button.setAttribute('aria-checked', String(next));
      config.onChange?.(next);
      if (config.repaint !== false) repaint();
    });
    control.appendChild(button);
  } else if (config.type === 'number') {
    const stepper = document.createElement('div');
    stepper.className = 'stepper';
    const value = Number(getSetting(config.key, config.min || 0));
    stepper.innerHTML = `<button class="stepper-btn" title="减少">${icon('minus', 15)}</button><span class="stepper-value">${formatNumber(value, config)}</span><button class="stepper-btn" title="增加">${icon('plus', 15)}</button>`;
    const label = stepper.querySelector('.stepper-value');
    const [minus, plus] = stepper.querySelectorAll('button');
    const apply = (delta) => {
      let next = Number(getSetting(config.key, config.min || 0)) + delta * (config.step || 1);
      next = Math.max(config.min ?? 0, Math.min(config.max ?? 9999, next));
      if (config.float) next = Math.round(next * 10) / 10;
      setSetting(config.key, next);
      label.textContent = formatNumber(next, config);
      config.onChange?.(next);
    };
    minus.addEventListener('click', () => apply(-1));
    plus.addEventListener('click', () => apply(1));
    control.appendChild(stepper);
  } else if (config.type === 'stepInput') {
    // 两侧各一组步进按钮，中间是可填值的输入框。
    const wrap = document.createElement('div');
    wrap.className = 'stepper stepper-input';
    const read = () => {
      const stored = Number(getSetting(config.key, config.min ?? 0));
      return Number.isFinite(stored) ? stored : config.min ?? 0;
    };
    const commit = (next) => {
      const value = Math.max(config.min ?? 0, Math.min(config.max ?? 100, Math.round(next)));
      setSetting(config.key, value);
      input.value = String(value);
      config.onChange?.(value);
    };
    const field = document.createElement('div');
    field.className = 'stepper-field';
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'stepper-field-value';
    input.min = String(config.min ?? 0);
    input.max = String(config.max ?? 100);
    input.step = '1';
    input.value = String(read());
    input.setAttribute('aria-label', config.title);
    const readInput = () => {
      const parsed = Number(input.value);
      return input.value.trim() !== '' && Number.isFinite(parsed) ? parsed : read();
    };
    input.addEventListener('change', () => commit(readInput()));
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      commit(readInput());
    });
    field.appendChild(input);
    if (config.unit) {
      const unit = document.createElement('span');
      unit.className = 'stepper-unit';
      unit.textContent = config.unit;
      field.appendChild(unit);
    }
    const makeStep = (step) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'stepper-btn wide';
      button.textContent = step > 0 ? `+${step}` : String(step);
      button.title = `${step > 0 ? '增加' : '减少'} ${Math.abs(step)}${config.unit || ''}`;
      button.addEventListener('click', () => commit(read() + step));
      return button;
    };
    for (const step of config.steps.filter((step) => step < 0).sort((a, b) => a - b)) wrap.appendChild(makeStep(step));
    wrap.appendChild(field);
    for (const step of config.steps.filter((step) => step > 0).sort((a, b) => a - b)) wrap.appendChild(makeStep(step));
    control.appendChild(wrap);
  } else if (config.type === 'select') {
    const button = document.createElement('button');
    button.className = 'select-btn';
    if (config.disabled) {
      button.disabled = true;
      row.classList.add('is-disabled');
    }
    const current = getSetting(config.key);
    button.innerHTML = `<span>${escapeHtml(config.valueMap[current] ?? String(current ?? ''))}</span>${icon('chevronDown', 14)}`;
    button.addEventListener('click', () => {
      openMenu(
        button,
        Object.entries(config.valueMap).map(([value, label]) => ({
          label,
          active: String(getSetting(config.key)) === String(value),
          onClick: () => {
            const next = config.numeric ? Number(value) : value;
            setSetting(config.key, next);
            config.onChange?.(next);
            repaint();
          },
        }))
      );
    });
    control.appendChild(button);
  } else if (config.type === 'font') {
    const current = String(getSetting(config.key) || '');
    const button = document.createElement('button');
    button.className = 'select-btn';
    button.innerHTML = `${icon('chevronDown', 14)}`;
    const label = document.createElement('span');
    label.textContent = current || config.followLabel || '跟随默认';
    // 当前值按字体自身字形显示；显示名（中文名）在清单到达后补上。
    if (current) {
      label.style.fontFamily = `"${current}"`;
      fontLabelOf(current, config.followLabel).then((text) => {
        label.textContent = text;
      });
    }
    button.prepend(label);
    button.addEventListener('click', () => {
      openFontPicker({
        current,
        followLabel: config.followLabel,
        onPick: (name) => {
          setSetting(config.key, name);
          config.onChange?.(name);
          repaint();
        },
      });
    });
    control.appendChild(button);
    // 读不到系统字体清单的平台（非 Windows、安卓）整块不出现，连分组标签一起摘掉。
    listFonts().then((fonts) => {
      if (fonts.length) return;
      const group = row.closest('.settings-group');
      const label = group?.previousElementSibling;
      row.remove();
      if (group && !group.children.length) group.remove();
      if (label?.classList.contains('settings-group-label')) label.remove();
    });
  } else if (config.type === 'action') {
    let value = null;
    if (config.value) {
      value = document.createElement('span');
      value.className = 'value-text';
      value.textContent = config.value;
    }
    bindActionRow(row, control, config, ctx, repaint, value);
  } else if (config.type === 'info') {
    const value = document.createElement('span');
    value.className = 'value-text';
    value.textContent = config.value ?? '';
    // 超长值会被省略号截断，悬停时给出全文。
    value.title = config.value ?? '';
    control.appendChild(value);
  } else if (config.type === 'colors') {
    const swatches = document.createElement('div');
    swatches.className = 'swatches';
    // 预设色来自当前皮肤 registry，第一项为默认色。
    const accents = skinAccents(currentSkin().id);
    const fallback = accents[0].color;
    const current = String(currentAccentValue()).toLowerCase();
    for (const accent of accents) {
      const isDefault = accent.color.toLowerCase() === fallback.toLowerCase();
      const swatch = document.createElement('button');
      swatch.className = `swatch${current === accent.color.toLowerCase() ? ' active' : ''}`;
      // 色块按当前明暗档换算后显示。
      swatch.style.background = accentForMode(currentSkin().id, accent.color, currentMode());
      swatch.title = isDefault ? `${accent.name}（这套皮肤的默认色）` : accent.name;
      swatch.setAttribute('aria-label', accent.name);
      swatch.addEventListener('click', () => {
        setAccent(accent.color, isDefault);
        repaint();
      });
      swatches.appendChild(swatch);
    }
    // 自定义色写入当前皮肤的自选主题色。
    const custom = !accents.some((accent) => accent.color.toLowerCase() === current);
    const picker = document.createElement('button');
    picker.className = `swatch swatch-custom${custom ? ' active' : ''}`;
    picker.title = custom ? `自定义：${current}` : '自定义颜色';
    if (custom) picker.style.background = current;
    picker.insertAdjacentHTML('beforeend', icon('plus', 14));
    picker.addEventListener('click', async () => {
      const input = await promptDialog({
        title: '自定义主题色',
        text: '输入十六进制色值，例如 #7C4DFF（也可以不写 #）',
        placeholder: '#7C4DFF',
        value: custom ? current : '',
      });
      if (input === null) return;
      const color = normalizeHex(input);
      if (!color) {
        toast('色值格式不对，需要 3 位或 6 位十六进制，比如 #7C4DFF');
        return;
      }
      setAccent(color);
      repaint();
    });
    swatches.appendChild(picker);
    return swatches;
  } else if (config.type === 'note') {
    row.classList.add('stack');
    const note = document.createElement('div');
    note.className = 'setting-desc';
    note.style.marginTop = '2px';
    note.textContent = config.desc;
    info.appendChild(note);
  }

  return row;
}

function formatNumber(value, config) {
  const number = config.float ? Math.round(Number(value) * 10) / 10 : Math.round(Number(value));
  return `${number}${config.unit || ''}`;
}

// ---------------------------------------------------------------- 各详情页 schema

// 当前 WebView 实际使用的 GPU：ANGLE 字符串里取设备名。
function currentRendererName() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const raw = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    const angled = /^ANGLE \([^,]+,\s*(.+)\)$/.exec(raw);
    const name = angled ? angled[1] : raw;
    return name
      .replace(/\s*\(0x[0-9A-Fa-f]+\)/, '')
      .replace(/\s*(Direct3D11|D3D11|Direct3D9|OpenGL|Vulkan|Metal).*$/, '')
      .trim();
  } catch {
    return '';
  }
}

function detailSections(key, ctx, repaint) {
  switch (key) {
    case 'appearance': {
      const skinId = currentSkin().id;
      const modes = skinModes(skinId);
      const locked = modes.length === 1;
      const accentLocked = !skinAllowsAccent(skinId);
      const fontLocked = !skinAllowsFont(skinId);
      const overrideLocked = !skinAllowsOverrides(skinId);
      const overrideOn = getSetting('appearance.overridesEnabled') !== false;
      const LOCKED_HINT = '当前皮肤只提供一套配色，明暗随皮肤固定；换一套支持双主题的皮肤即可切换';
      return [
        {
          label: '皮肤',
          rows: [{ type: 'skin' }],
        },
        {
          label: '皮肤包',
          rows: [
            {
              type: 'action',
              kind: 'external',
              title: '安装皮肤包',
              desc: '从 JSON 文件安装；同 id 覆盖，安装后立即切换',
              onClick: (ctx, repaint) => pickJsonFile(async (file) => {
                try {
                  const result = installSkinPack(JSON.parse(await file.text()));
                  if (!result.ok) {
                    toast(`安装失败：${result.error}`, 'error');
                    return;
                  }
                  await applySkin(result.pack.id);
                  repaint();
                  toast(`已安装「${result.pack.name}」`, 'success');
                } catch (error) {
                  toast(`安装失败：${error?.message || error}`, 'error');
                }
              }),
            },
            {
              type: 'action',
              kind: 'external',
              title: '导出当前皮肤',
              desc: '内置皮肤导出空白模板，皮肤包导出原文；改完 vars 再装回来',
              onClick: async () => {
                const skin = currentSkin();
                const pack = skin.base ? skin : templatePack(skin);
                const saved = await saveJsonFile(`starveil-skin-${skin.id}.json`, pack);
                if (saved.ok) toast(saved.where ? `已导出到 ${saved.where}` : '皮肤包已导出', 'success');
              },
            },
            ...(currentSkin().base
              ? [{
                type: 'action',
                title: '删除当前皮肤包',
                desc: '从本机移除；同步包只带皮肤 id，包本体不跨设备',
                onClick: async (ctx, repaint) => {
                  const skin = currentSkin();
                  const ok = await confirmDialog({
                    title: '删除皮肤包',
                    text: `「${skin.name}」将从本机移除。`,
                    okLabel: '删除',
                    danger: true,
                  });
                  if (!ok) return;
                  removeSkinPack(skin.id);
                  await applySkin(DEFAULT_SKIN_ID);
                  repaint();
                  toast('皮肤包已删除', 'success');
                },
              }]
              : []),
          ],
        },
        {
          label: '显示主题',
          rows: [
            {
              type: 'radioGroup',
              key: 'appearance.theme',
              // 只列出皮肤支持的明暗档；单档皮肤这一行不可点，存的偏好留着不动。
              lockedValue: locked ? modes[0] : '',
              options: [
                ...(locked ? [] : [{ label: '跟随系统', value: 'system', desc: '随系统的深色/浅色设置自动切换' }]),
                ...(modes.includes('light') ? [{ label: '浅色模式', value: 'light', desc: locked ? LOCKED_HINT : '' }] : []),
                ...(modes.includes('dark') ? [{ label: '深色模式', value: 'dark', desc: locked ? LOCKED_HINT : '' }] : []),
              ],
              onChange: () => {
                state.settings.theme = getSetting('appearance.theme');
                applyTheme();
              },
            },
          ],
        },
        {
          label: '主题颜色',
          rows: accentLocked
            ? [{ type: 'info', title: '主题色', desc: '这套皮肤固定主题色，不提供色板与自定义色', value: skinAccents(skinId)[0].name }]
            : [{ type: 'colors' }],
        },
        ...(!IS_MOBILE
          ? [{
            label: '界面字体',
            rows: fontLocked
              ? [{ type: 'info', title: '字体', desc: '这套皮肤固定字体，不提供界面字体选择', value: '跟随皮肤' }]
              : [{
                type: 'font',
                key: 'appearance.font',
                title: '字体',
                desc: '作用于整个界面与标题；字体里没有的字回落到皮肤自带字体',
                followLabel: '跟随皮肤',
              }],
          }]
          : []),
        {
          label: '界面密度',
          rows: overrideLocked
            ? [{ type: 'info', title: '卡片与列表间距', desc: '这套皮肤固定间距，不提供密度调整', value: '跟随皮肤' }]
            : [{ type: 'select', key: 'appearance.density', title: '卡片与列表间距', valueMap: { comfortable: '标准', compact: '紧凑', relaxed: '宽松' } }],
        },
        {
          label: '动效',
          rows: [{
            type: 'radioGroup',
            key: 'appearance.motion',
            options: [
              { label: '完整', value: 'full', desc: '保留全部过渡、入场与加载动画' },
              { label: '精简', value: 'reduced', desc: '过渡减半，去掉入场位移与循环动画' },
              { label: '关闭', value: 'off', desc: '只关界面动效，不影响弹幕与播放' },
            ],
          }],
        },
        {
          label: '高级外观',
          rows: overrideLocked
            ? [{ type: 'info', title: '自定义', desc: '这套皮肤固定形状、间距与动效，不提供高级外观调整', value: '跟随皮肤' }]
            : [
              {
                type: 'switch',
                key: 'appearance.overridesEnabled',
                title: '自定义形状、间距与动效',
                desc: '关闭后回到皮肤自带取值，调整过的数值保留',
              },
              ...(overrideOn
                ? [
                  ...OVERRIDE_GROUPS.flatMap((group) => group.items.map((item) => ({
                    type: 'override',
                    item,
                    title: `${group.label} · ${item.label}`,
                  }))),
                  {
                    type: 'action',
                    kind: 'run',
                    title: '恢复皮肤默认值',
                    desc: '清除全部覆盖项，回到当前皮肤自带的取值',
                    onClick: () => setSetting('appearance.overrides', {}),
                  },
                ]
                : []),
            ],
        },
        // 屏幕方向只有移动端有意义：桌面窗口的尺寸方向由用户自己拖。
        ...(IS_MOBILE
          ? [{
            label: '屏幕方向',
            rows: [
              {
                type: 'radioGroup',
                key: 'appearance.orientation',
                options: [
                  { label: '自动', value: 'auto', desc: '跟随设备重力方向旋转' },
                  { label: '固定竖屏', value: 'portrait', desc: '手机转成横向时也保持竖屏' },
                  { label: '固定横屏', value: 'landscape', desc: '适合看直播，画面更大' },
                ],
                onChange: (value) => {
                  api.setScreenOrientation(value).catch((error) => console.warn('设置屏幕方向失败', error));
                },
              },
              {
                type: 'switch',
                key: 'appearance.gravityRotation',
                title: '启用重力感应旋屏',
                desc: '可通过重力感应翻转全屏画面；另一条长边朝下时自动反向，关闭后固定一个方向',
              },
            ],
          }]
          : [{
            label: '窗口',
            rows: [
              { type: 'switch', key: 'other.rememberWindow', title: '记住窗口大小和位置', desc: '下次启动时恢复上次的窗口尺寸' },
              {
                type: 'switch',
                key: 'other.customTitlebar',
                title: '自绘标题栏',
                desc: '跟随主题配色；关闭后改用系统标题栏，由系统绘制边框与标题',
                onChange: () => applyCustomTitlebar(),
              },
            ],
          }]),
      ];
    }
    case 'home':
      return [
        {
          label: '首页内容',
          rows: [
            {
              type: 'select',
              key: 'home.platform',
              title: '默认平台',
              desc: '启动时进入的平台，切换标签不会改动它',
              valueMap: Object.fromEntries(Object.entries(PLATFORM_META).map(([id, meta]) => [id, meta.name])),
              onChange: (value) => ctx.selectPlatform(value, { silent: true }),
            },
            { type: 'select', key: 'home.cardSize', title: '卡片尺寸', valueMap: { small: '小', medium: '标准', large: '大' }, onChange: (value) => applyCardSize(value) },
            { type: 'switch', key: 'home.autoRefresh', title: '回到首页时自动刷新', desc: '关闭后保留上次的推荐列表，点刷新才重新请求' },
            { type: 'switch', key: 'home.showMore', title: '显示「加载更多」', desc: '关闭后只显示首屏推荐，不再自动追加下一页' },
          ],
        },
        { label: '排序', rows: [{ type: 'info', title: '推荐排序', desc: '按平台默认热度排序', value: '人气优先' }] },
      ];
    case 'playback': {
      // 定时关闭的状态由应用层维护，这里只读。
      const timerInfo = ctx.sleepTimer?.() || { enabled: false, minutes: getSetting('timer.minutes'), remaining: 0 };
      const timerMinutes = timerInfo.enabled ? Math.max(1, Math.ceil(timerInfo.remaining / 60000)) : 0;
      return [
        {
          label: '播放器',
          rows: [
            ...(IS_MOBILE
              ? []
              : [
                  {
                    type: 'select',
                    key: 'player.gpu',
                    title: '图形设备',
                    desc: '重启后生效；软件渲染只在画面异常时用',
                    valueMap: {
                      auto: '自动（跟随系统）',
                      low: '核显',
                      high: '独立显卡',
                      off: '关闭硬件加速',
                    },
                    onChange: (mode) => {
                      api.setGpuMode(mode)
                        .then(() => toast('重启后生效', 'success'))
                        .catch((error) => toast(String(error), 'error'));
                    },
                  },
                  { type: 'info', title: '当前渲染器', value: currentRendererName() || '未知' },
                ]),
            { type: 'switch', key: 'player.rememberQuality', title: '记住清晰度', desc: '同一平台下次进入直播间时沿用上次选择' },
            {
              type: 'select',
              key: 'player.defaultQuality',
              title: '默认清晰度',
              desc: '没有记住的清晰度时按这里选；平台没提供对应档位时退回平台默认档',
              valueMap: {
                auto: '跟随平台',
                highest: '最高清晰度',
                // 键名不能是纯数字，否则对象键按数值排序会打乱菜单顺序。
                fullhd: '1080P 优先',
                hd: '720P 优先',
                sd: '480P 优先',
                smooth: '流畅优先',
              },
              onChange: () => {
                // 改默认清晰度时清掉各平台记住的档位；键面前缀与 room.js 一致。
                for (const key of Object.keys(localStorage)) {
                  if (key.startsWith('simple-live.quality.')) localStorage.removeItem(key);
                }
                toast('默认清晰度已更新，进入直播间时生效');
              },
            },
            {
              type: 'select',
              key: 'player.buffer',
              title: '播放缓冲',
              desc: '觉得画面比弹幕慢好几秒就选低延迟；网络一般时保持标准。改完重新进直播间生效。',
              valueMap: Object.fromEntries(Object.entries(BUFFER_PRESETS).map(([key, preset]) => [key, preset.label])),
              onChange: (value) => toast(`已切到「${BUFFER_PRESETS[value]?.label || value}」，重新进入直播间生效`),
            },
            { type: 'switch', key: 'player.autoSwitchLine', title: '播放失败自动换线', desc: '当前线路连续失败时自动尝试下一条' },
            { type: 'switch', key: 'player.autoRefresh', title: '直播流自动刷新', desc: '长时间播放后重新获取直链，避免地址过期' },
            { type: 'switch', key: 'player.forceHttps', title: '强制 HTTPS', desc: '把平台下发的 http 链接改为 https（部分 CDN 不支持时请关闭）' },
            { type: 'select', key: 'player.scaleMode', title: '画面尺寸', valueMap: Object.fromEntries(SCALE_MODES), onChange: (value) => applyScaleMode(value) },
          ],
        },
        {
          label: '直播间',
          rows: [
            { type: 'switch', key: 'player.autoFullscreen', title: '进入直播间自动全屏' },
            { type: 'switch', key: 'player.muteOnStart', title: '进入直播间默认静音' },
            { type: 'switch', key: 'live.autoSwitchNext', title: '关播后自动换下一个', desc: '当前房间确认下播后，自动切到关注列表里的下一个直播间' },
            { type: 'switch', key: 'live.allowBackground', title: '允许后台继续播放', desc: '窗口失去焦点时保持视频与弹幕连接' },
            { type: 'switch', key: 'live.gesture', title: '手势调节音量 / 亮度', desc: '触屏：左半屏上下滑调亮度，右半屏调音量；桌面：画面上滚动滚轮调音量' },
            // 滚轮只在桌面生效，移动端不显示这一项。
            ...(IS_MOBILE
              ? []
              : [
                  {
                    type: 'stepInput',
                    key: 'live.wheelStep',
                    title: '滚轮调音量步进',
                    desc: '滚轮滚一格增减的音量',
                    min: 1,
                    max: 50,
                    unit: '%',
                    steps: [-10, -1, 1, 10],
                  },
                ]),
            { type: 'switch', key: 'live.hideDanmakuOnMinimize', title: '最小化时隐藏弹幕' },
          ],
        },
        {
          label: '定时关闭',
          rows: [
            { type: 'switch', key: 'timer.enabled', title: '启用定时关闭', desc: '直播间「更多 → 定时关闭」也是同一个开关，两边同步', onChange: () => ctx.restartTimer?.() },
            { type: 'number', key: 'timer.minutes', title: '自动关闭时间', desc: '从开启那一刻开始倒计时', min: 5, max: 720, step: 5, unit: ' 分钟', onChange: () => ctx.restartTimer?.() },
            { type: 'switch', key: 'timer.once', title: '只生效一次', desc: '计时结束退出应用后自动关闭定时关闭；不打开则每次启动应用都会重新计时' },
            {
              type: 'info',
              title: '当前状态',
              desc: timerInfo.enabled
                ? `约 ${timerMinutes} 分钟后自动退出应用${getSetting('timer.once') ? '，退出后自动关闭' : '，每次启动都会重新计时'}`
                : '未开启，可以在直播间「更多」里直接开',
              value: timerInfo.enabled ? '计时中' : '关闭',
            },
          ],
        },
        {
          label: '提示',
          rows: [{ type: 'info', title: '平台差异', desc: '虎牙不提供贡献榜；抖音、快手已支持观看与账号登录，弹幕暂未接入，快手搜索暂不可用', value: '五站可选' }],
        },
      ];
    }
    case 'danmaku': {
      const groups = [
        {
          label: '弹幕屏蔽',
          rows: [
            { type: 'switch', key: 'danmaku.block', title: '启用弹幕屏蔽', desc: '关闭后，关键词屏蔽会暂时失效' },
            {
              type: 'action',
              title: '关键词屏蔽',
              desc: '弹幕内容包含其中任意一个词就不显示',
              value: blockKeywordsOf().length ? `${blockKeywordsOf().length} 个` : '未设置',
              onClick: (sectionCtx, repaint, valueEl) =>
                openBlockKeywordsDialog({
                  onChange: (items) => {
                    if (valueEl) valueEl.textContent = items.length ? `${items.length} 个` : '未设置';
                  },
                }),
            },
          ],
        },
        {
          label: '弹幕显示',
          rows: [
            { type: 'switch', key: 'danmaku.enabled', title: '默认开启弹幕' },
            presetRow('danmaku.area', '显示区域', DANMAKU_PRESETS.area, (value) => `${value}%`, '弹幕占据播放器顶部的高度比例'),
            presetRow('danmaku.lines', '显示几行', DANMAKU_PRESETS.lines, (value) => `${value} 行`, '按区域优先，超出可用高度时自动收紧'),
            { type: 'switch', key: 'danmaku.emoji', title: '显示弹幕表情', desc: '关闭后按带中括号的表情代码显示；Unicode emoji 不受影响' },
            presetRow('danmaku.bigEmojiLines', '大表情大小', DANMAKU_PRESETS.bigEmoji, (value) => `${value} 行`, '只能单独发送的大表情占几行高；占几行就预留几条弹幕轨道，旁边的弹幕会自动让开'),
            { type: 'select', key: 'danmaku.speed', title: '滚动速度', desc: '固定像素速度，不随屏幕大小变化', numeric: false, valueMap: Object.fromEntries(DANMAKU_SPEED_OPTIONS.map(({ value, label }) => [value, label])) },
            presetRow('danmaku.opacity', '不透明度', DANMAKU_PRESETS.opacity, (value) => `${value}%`),
            presetRow('danmaku.font', '字体大小', DANMAKU_PRESETS.font, (value) => `${value} px`),
            ...(IS_MOBILE ? [] : [{ type: 'font', key: 'danmaku.fontFamily', title: '字体', desc: '作用于弹幕画布与右侧聊天列表', followLabel: '跟随界面' }]),
            { type: 'select', key: 'danmaku.weight', title: '字体粗细', numeric: true, valueMap: { 300: '极细', 400: '很细', 500: '正常', 600: '小粗', 700: '偏粗', 800: '很粗', 900: '极粗' } },
            { type: 'switch', key: 'danmaku.stroke', title: '弹幕描边' },
            presetRow('danmaku.strokeWidth', '描边宽度', DANMAKU_PRESETS.strokeWidth, (value) => `${value} px`),
            { type: 'select', key: 'danmaku.fps', title: '帧率上限', desc: '限制弹幕层的重绘频率，越低越省电', numeric: true, valueMap: FPS_MAP },
            presetRow('danmaku.safeTop', '顶部安全边距', DANMAKU_PRESETS.safe, (value) => `${value} px`, '相对画面顶端；0 表示贴着顶端'),
            presetRow('danmaku.safeBottom', '底部安全边距', DANMAKU_PRESETS.safe, (value) => `${value} px`),
          ],
        },
        {
          label: '发送弹幕',
          rows: [
            {
              type: 'switch',
              key: 'danmaku.localSend',
              title: '本地弹幕',
              desc: '所有平台的直播间聊天栏底部出现输入框；内容只在本机的弹幕层与聊天区显示，不接入平台的弹幕与聊天系统',
              confirm: {
                title: '开启本地弹幕',
                text: '输入框会在所有平台的直播间出现，发送的内容只显示在这台设备上，不会发送到平台，其他人看不到。纯本地娱乐功能。',
                okLabel: '开启',
              },
            },
          ],
        },
        {
          label: '性能',
          rows: [
            {
              type: 'select',
              key: 'danmaku.perf',
              title: '性能档位',
              desc: '弹幕密集时卡顿就往下调：流畅档降低画布精度，极速档再关描边、缩小弹幕间隔并收紧位图缓存',
              valueMap: PERF_MAP,
            },
            presetRow('danmaku.queueWait', '排队等待上限', DANMAKU_PRESETS.queueWait, (value) => `${(value / 1000).toFixed(1)} 秒`, '轨道全满时弹幕最多等这么久，超时的直接丢弃；调小更跟手，调大保留更多'),
            {
              type: 'select',
              key: 'danmaku.renderer',
              title: '渲染后端',
              desc: '自动依次尝试 DOM 合成、WebGPU、Canvas 2D；DOM 把每条弹幕的位移交给合成器线程，显卡与内存开销最低',
              valueMap: RENDERER_MAP,
            },
            {
              type: 'select',
              key: 'danmaku.texCache',
              title: '位图缓存',
              desc: '缓存已光栅化的弹幕文字，命中就不重画；调小更省内存，文字差异大时重画变多',
              numeric: true,
              valueMap: TEX_CACHE_MAP,
            },
          ],
        },
        {
          label: '聊天区',
          rows: [
            {
              type: 'select',
              key: 'chat.maxMessages',
              title: '聊天记录上限',
              desc: '本次进房保留的消息条数，翻记录时用；超出后成批丢弃最早的',
              numeric: true,
              valueMap: { 20000: '2 万条', 10000: '1 万条', 5000: '5000 条', 1000: '1000 条' },
            },
          ],
        },
        {
          label: '重复弹幕',
          rows: [
            {
              type: 'switch',
              key: 'danmaku.merge',
              title: '重复弹幕合并',
              desc: '同一条弹幕在屏上只留一条，尾部标 ×N 并随新消息增长，离开屏幕后从 ×1 重新计数；与重复过滤互斥，开启时判定模式、判定窗口与过滤步长都不生效',
              disabled: getSetting('danmaku.dedupe'),
            },
            {
              type: 'switch',
              key: 'danmaku.dedupe',
              title: '重复过滤',
              desc: '窗口内重复到第 N 条起直接丢弃，不上屏；与重复弹幕合并互斥',
              disabled: getSetting('danmaku.merge'),
            },
            {
              type: 'select',
              key: 'danmaku.dedupeMode',
              title: '判定模式',
              desc: '重复过滤的判定口径：按内容只比正文，按用户只比昵称；重复弹幕合并固定按内容合并',
              valueMap: { content: '按内容', user: '按用户' },
              disabled: getSetting('danmaku.merge'),
            },
            { ...presetRow('danmaku.dedupeWindow', '判定窗口', DANMAKU_PRESETS.dedupeWindow, (value) => `${value} 秒`, '重复判定的时间范围，超出后重新计数'), disabled: getSetting('danmaku.merge') },
            { ...presetRow('danmaku.dedupeStep', '过滤步长', DANMAKU_PRESETS.dedupeStep, (value) => `${value}`, '窗口内重复到第几条开始丢，2 表示第二条就丢，后面的也一起丢'), disabled: getSetting('danmaku.merge') },
          ],
        },
        { label: '提示', rows: [{ type: 'info', title: '即时生效', desc: '修改会立即保存，并在当前/下一个直播间生效', value: '已保存到本机' }] },
      ];
      // 发送弹幕默认隐藏，需在「关于」页连点版本号 7 次解锁。
      if (getSetting('danmaku.sendUnlocked')) {
        groups.push({
          label: '平台发送（实验）',
          rows: [
            {
              type: 'switch',
              key: 'danmaku.sendEnabled',
              title: '允许发送弹幕',
              desc: '开启后哔哩哔哩直播间的聊天栏底部出现输入框，发送前还会再确认一次；仅支持纯文本',
            },
            {
              type: 'info',
              title: '需要登录',
              desc: '发弹幕用的是账号 Cookie，未登录或登录态失效时会直接失败，不会静默吞掉',
              value: '账号管理',
            },
          ],
        });
      }
      return groups;
    }
    case 'follow':
      return [
        {
          label: '关注状态',
          rows: [
            {
              type: 'switch',
              key: 'follow.autoRefresh',
              title: '进入页面自动刷新',
              desc: '打开后每次进入关注页都刷新一次直播状态（并发数见下方）；默认关闭，避免一进页面就打几十个请求。',
            },
            {
              type: 'switch',
              key: 'follow.refreshOnLaunch',
              title: '启动应用自动刷新',
              desc: '每次启动应用后刷新一遍全部关注主播的直播状态；关注多时启动初期会有较多请求。',
            },
            { type: 'info', title: '手动刷新', desc: '点击左上角的刷新按钮，随时刷新全部关注主播的直播状态。', value: '左上角 ↻' },
            { type: 'select', key: 'follow.threads', title: '更新线程数', numeric: true, valueMap: { 0: '自动', 1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8' } },
            { type: 'select', key: 'follow.pageSize', title: '关注每页数量', numeric: true, valueMap: { 50: '50', 100: '100', 150: '150', 200: '200', 300: '300', 400: '400' } },
          ],
        },
        {
          label: '排序',
          rows: [
            // 排序按近期观看次数，直播中的始终排在前面。
            { type: 'select', key: 'follow.sortWindow', title: '按进房热度排序', numeric: true, valueMap: { 7: '近 7 天的进房次数', 15: '近 15 天的进房次数', 0: '累计进房次数' }, desc: '直播中的主播始终排在前面；这一项决定其余情况下的顺序。' },
          ],
        },
      ];
    case 'other': {
      const ttl = Math.round(keepTime() / 60000);
      const kept = pageCount();
      return [
        {
          label: '内存管理',
          rows: [
            {
              type: 'radioGroup',
              key: 'other.memoryLevel',
              options: [
                { label: '默认', value: 'normal', desc: '需要平台资源的页面离开后保留 10 分钟，回来不用重新加载' },
                { label: '低内存', value: 'low', desc: '保留时间缩到 1 分钟，回来重新请求；长时间开着更省内存' },
              ],
              onChange: () => sweepPages(),
            },
            {
              type: 'info',
              title: '保留中的页面',
              desc: `离开超过 ${ttl} 分钟未回到的页面整页释放，回来重新加载；关注与设置离开即释放，直播间离开即断开播放与弹幕连接`,
              value: kept ? `${kept} 个` : '无',
            },
            {
              type: 'action',
              kind: 'run',
              title: '立即释放',
              desc: '清掉保留中的全部页面，再进入时重新加载',
              onClick: (_, repaint) => {
                dropAllPages();
                repaint();
                toast('已释放保留的页面');
              },
            },
          ],
        },
      ];
    }
    default:
      return [{ label: '设置', rows: [{ type: 'info', title: '这个页面还在整理中', value: '' }] }];
  }
}

function applyCardSize(size) {
  document.body.dataset.cardSize = size;
}

function applyScaleMode(mode) {
  const player = document.getElementById('player');
  if (player) player.style.objectFit = objectFitFor(mode);
}

// ---------------------------------------------------------------- 特殊页
