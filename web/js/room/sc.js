// SC 列表、横屏悬浮层、竖屏浮层与撤下计时。

import { icon } from '../ui/icons.js';
import { state } from '../data/store/index.js';
import { motionDelay } from '../core/motion.js';
import { avatarHtml, bindImageFallback, escapeHtml } from '../ui/components/index.js';
import * as cfg from './config.js';
const { SC_FLOAT_MIN_MS, SC_PRICE_FULL, SC_FLOAT_MAX_DEFAULT } = cfg;
// 竖屏 SC 胶囊：新到的一条展开这么久，之后折叠成胶囊。
const SC_CAPSULE_OPEN_MS = 1000;

export function registerSc(S) {
  let sheetEntry = null;
  let sheetHideTimer = 0;
  let sheetKeyHandler = null;

  function scTierColors(sc) {
    const fallback = [
      [1000, '#f7e6b8', '#b8860b'],
      [500, '#ffdede', '#c94f4f'],
      [100, '#ffe6c7', '#d9762a'],
      [50, '#d8f4fb', '#3f9fbe'],
      [30, '#e2ebff', '#4c78d8'],
    ];
    const tier = fallback.find(([price]) => Number(sc.price) >= price) || [0, '#ffe3ed', '#d85a84'];
    return {
      top: sc.background_color || tier[1],
      bottom: sc.background_bottom_color || tier[2],
    };
  }
  function setScColors(node, sc) {
    const { top, bottom } = scTierColors(sc);
    node.style.setProperty('--sc-bg', top);
    node.style.setProperty('--sc-bg-strong', bottom);
  }
  function paintScChatLine(line, sc) {
    setScColors(line, sc);
  }
  /// 徽标：真实 SC 与大礼物显示金额，舰长 / 钻粉补贴的 SC 显示角色名。
  function scPrice(sc) {
    if (sc?.label) return String(sc.label);
    return `¥${Number(sc?.price) || 0}`;
  }
  function clearScTimer(entry) {
    const timer = S.session.scTimers.get(entry);
    if (timer) clearTimeout(timer);
    S.session.scTimers.delete(entry);
  }
  function removeScMessage(entry, reason = 'expired') {
    if (!S.session.scMessages.includes(entry)) return;
    clearScTimer(entry);
    // 手动结束同时撤掉屏上的卡；平台到期只归档，屏上的卡按自己的时间走。
    if (reason === 'manual') dropScFloat(entry);
    S.session.scMessages = S.session.scMessages.filter((item) => item !== entry);
    S.session.scHistory.unshift({ ...entry, endedAt: Date.now(), reason });
    if (S.session.scHistory.length > 200) S.session.scHistory.pop();
    const counter = S.$('superchat-count');
    if (counter) counter.textContent = String(S.session.scMessages.length);
    renderScOverlay();
    if (S.session.tab === 'sc') {
      S.renderChatTab();
      S.syncChatTabUnderline();
    }
  }
  function scheduleScRemoval(entry) {
    clearScTimer(entry);
    if (!state.settings.player.superChatAutoRemove) return;
    const end = Number(entry.sc.end_time) || 0;
    const delay = end > 0 ? Math.max(4000, end * 1000 - Date.now()) : 60_000;
    S.session.scTimers.set(
      entry,
      setTimeout(() => removeScMessage(entry), Math.min(delay, 24 * 60 * 60 * 1000))
    );
  }
  function clearScFloatTimer(entry) {
    const timer = S.session.scFloatTimers.get(entry);
    if (timer) clearTimeout(timer);
    S.session.scFloatTimers.delete(entry);
  }
  /// 新 SC 进屏：浮动层自己一份，退出不依赖 SC 面板里的那条。
  function clearScCapsuleTimer(entry) {
    if (entry.capsuleTimer) clearTimeout(entry.capsuleTimer);
    entry.capsuleTimer = 0;
  }
  function collapseScCapsule(entry) {
    clearScCapsuleTimer(entry);
    entry.capsuleExpanded = false;
  }
  /// 新 SC 进来展开 1 秒；前一条仍在展开时立刻折叠，让位给新的一条。
  function expandScCapsule(entry) {
    for (const other of S.session.scFloats) {
      if (other !== entry && other.capsuleExpanded) collapseScCapsule(other);
    }
    clearScCapsuleTimer(entry);
    entry.capsuleExpanded = true;
    entry.capsuleTimer = setTimeout(() => {
      entry.capsuleTimer = 0;
      entry.capsuleExpanded = false;
      if (!S.session.destroyed && useScChatLayer()) renderScOverlay();
    }, SC_CAPSULE_OPEN_MS);
  }
  function addScFloat(entry) {
    if (!entry.sc || entry.historical || entry.floatDismissed) return;
    if (!S.session.scFloats.includes(entry)) S.session.scFloats.push(entry);
    expandScCapsule(entry);
  }
  function dropScFloat(entry) {
    clearScFloatTimer(entry);
    collapseScCapsule(entry);
    const index = S.session.scFloats.indexOf(entry);
    if (index >= 0) S.session.scFloats.splice(index, 1);
  }
  function dismissScFloat(entry) {
    entry.floatDismissed = true;
    dropScFloat(entry);
    renderScOverlay();
  }
  /// 到时撤下屏上的卡：只动浮动层，SC 面板那条不受影响。
  function expireScFloat(entry) {
    S.session.scFloatTimers.delete(entry);
    collapseScCapsule(entry);
    const index = S.session.scFloats.indexOf(entry);
    if (index >= 0) S.session.scFloats.splice(index, 1);
    renderScOverlay();
  }
  function scFloatLifetime(sc) {
    if (state.settings.player.superChatBalance === false) return 0;
    const max = (Number(state.settings.player.superChatMax) || SC_FLOAT_MAX_DEFAULT) * 1000;
    const min = SC_FLOAT_MIN_MS;
    if (max <= min) return max;
    const price = Math.max(0, Number(sc?.price) || 0);
    const ratio = Math.min(1, Math.log1p(price) / Math.log1p(SC_PRICE_FULL));
    return Math.round(min + (max - min) * ratio);
  }
  /// 排一次屏上撤下：均衡开着按金额算时长，关着跟随平台到期时间。
  /// 与 SC 面板的「到期自动消失」互不影响。
  function scheduleScFloatHide(entry) {
    clearScFloatTimer(entry);
    if (!S.session.scFloats.includes(entry) || entry.floatDismissed) return;
    const lifetime = scFloatLifetime(entry.sc);
    const end = (Number(entry.sc?.end_time) || 0) * 1000;
    const now = Date.now();
    const deadline = lifetime ? now + lifetime : end;
    entry.floatUntil = deadline;
    if (!deadline) return;
    const delay = deadline - now;
    if (delay <= 0) {
      expireScFloat(entry);
      return;
    }
    S.session.scFloatTimers.set(
      entry,
      setTimeout(() => expireScFloat(entry), Math.min(delay, 24 * 60 * 60 * 1000))
    );
  }
  /// 把已带 sc 的条目登记进 SC 页签、撤下计时与浮层。
  function registerScEntry(entry) {
    if (!entry?.sc || S.session.scMessages.includes(entry)) return;
    S.session.scMessages.push(entry);
    if (S.session.scMessages.length > 100) S.session.scMessages.shift();
    const counter = S.$('superchat-count');
    if (counter) counter.textContent = String(S.session.scMessages.length);
    scheduleScRemoval(entry);
    addScFloat(entry);
    scheduleScFloatHide(entry);
    renderScOverlay();
    if (S.session.tab === 'sc') {
      S.renderChatTab();
      S.syncChatTabUnderline();
    }
  }
  /// 从 SC 页签、计时器与浮层中撤出，不写归档；切换「视为 SC」开关时用。
  function dropScEntry(entry) {
    clearScTimer(entry);
    clearScFloatTimer(entry);
    collapseScCapsule(entry);
    entry.floatUntil = 0;
    S.session.scFloats = S.session.scFloats.filter((item) => item !== entry);
    S.session.scMessages = S.session.scMessages.filter((item) => item !== entry);
    const counter = S.$('superchat-count');
    if (counter) counter.textContent = String(S.session.scMessages.length);
    renderScOverlay();
    if (S.session.tab === 'sc') {
      S.renderChatTab();
      S.syncChatTabUnderline();
    }
  }
  function purgeExpiredSc() {
    if (!state.settings.player.superChatAutoRemove) return;
    const now = Date.now();
    for (const entry of [...S.session.scMessages]) {
      const end = Number(entry.sc.end_time) || 0;
      if (end > 0 && end * 1000 <= now) removeScMessage(entry);
    }
  }
  /// 竖屏（含桌面窄窗）把 SC 浮在聊天区顶部，横屏继续用画面内浮卡。
  function useScChatLayer() {
    return (
      Boolean(S.portraitQuery?.matches) &&
      !S.page.classList.contains('is-theater') &&
      !document.documentElement.classList.contains('is-pip')
    );
  }
  function activeScFloats(now = Date.now()) {
    return S.session.scFloats.filter(
      (entry) => !entry.floatDismissed && (!entry.floatUntil || entry.floatUntil > now)
    );
  }
  function boundEntries(node) {
    return node ? node._scEntry : null;
  }
  function buildScStrip(entry) {
    const strip = document.createElement('div');
    strip.className = 'sc-strip';
    strip.setAttribute('role', 'button');
    strip.setAttribute('tabindex', '0');
    strip.setAttribute('aria-label', '查看醒目留言全文');
    setScColors(strip, entry.sc);
    strip.innerHTML = `${avatarHtml(entry.user, entry.sc?.avatar, 22)}<span class="sc-strip-name">${escapeHtml(entry.user || '用户')}</span><span class="sc-strip-text">${escapeHtml(entry.text || '')}</span><span class="sc-strip-price">${scPrice(entry.sc)}</span><button type="button" class="sc-strip-close" title="从浮层撤下（SC 页签仍保留）" aria-label="撤下这条醒目留言">${icon('close', 14)}</button>`;
    strip.addEventListener('click', () => openScSheet(entry));
    strip.addEventListener('keydown', (event) => {
      if (event.target !== strip) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openScSheet(entry);
    });
    strip.querySelector('.sc-strip-close').addEventListener('click', (event) => {
      event.stopPropagation();
      dismissScFloat(entry);
    });
    bindImageFallback(strip);
    strip._scEntry = entry;
    return strip;
  }
  function buildScChip(entry) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'sc-chip';
    setScColors(chip, entry.sc);
    chip.setAttribute('aria-label', `查看 ${entry.user || '用户'} 的醒目留言 ${scPrice(entry.sc)}`);
    chip.innerHTML = `${avatarHtml(entry.user, entry.sc?.avatar, 22)}<span class="sc-chip-price">${scPrice(entry.sc)}</span>`;
    chip.addEventListener('click', () => openScSheet(entry));
    bindImageFallback(chip);
    chip._scEntry = entry;
    return chip;
  }
  function syncScLayerActive() {
    const layer = S.scChatLayer;
    if (!layer) return;
    for (const chip of layer.querySelectorAll('.sc-chip')) {
      chip.classList.toggle('is-active', chip._scEntry === sheetEntry);
    }
  }
  function clearScLayer(layer) {
    if (!layer) return;
    layer.replaceChildren();
    layer.classList.remove('is-sliding');
    layer._mode = '';
    layer._entry = null;
  }
  function renderScLayer(layer, active) {
    if (!layer) return;
    if (!active.length) {
      clearScLayer(layer);
      return;
    }
    const open = active.find((entry) => entry.capsuleExpanded);
    if (open) {
      if (layer._mode !== 'strip' || layer._entry !== open) {
        layer.replaceChildren(buildScStrip(open));
        layer._mode = 'strip';
        layer._entry = open;
      }
      return;
    }
    if (layer._mode !== 'chips' || !layer.firstElementChild?.classList.contains('sc-chips')) {
      const wrap = document.createElement('div');
      wrap.className = 'sc-chips';
      layer.replaceChildren(wrap);
      layer._mode = 'chips';
      layer._entry = null;
    }
    const wrap = layer.firstElementChild;
    const prevCount = wrap.children.length;
    const existing = new Map();
    for (const node of [...wrap.children]) existing.set(boundEntries(node), node);
    let index = 0;
    for (const entry of active) {
      let node = existing.get(entry);
      existing.delete(entry);
      if (!node) node = buildScChip(entry);
      const current = wrap.children[index] || null;
      if (node !== current) wrap.insertBefore(node, current);
      node.classList.toggle('is-active', entry === sheetEntry);
      index += 1;
    }
    for (const node of existing.values()) node.remove();
    while (wrap.children.length > active.length) wrap.lastElementChild.remove();
    if (wrap.children.length > prevCount) wrap.scrollLeft = wrap.scrollWidth;
  }
  function buildScFloatCard(entry, foldByDefault) {
    const { top, bottom } = scTierColors(entry.sc);
    const card = document.createElement('div');
    const expanded = entry.scOpen === undefined ? !foldByDefault : Boolean(entry.scOpen);
    card.className = `superchat-float-card${expanded ? ' expanded' : ''}`;
    card.dataset.end = String(entry.sc.end_time ?? '');
    card.style.backgroundColor = top;
    card.innerHTML = `
      <div class="superchat-float-head" role="button" tabindex="0" title="展开 / 收起" aria-expanded="${expanded ? 'true' : 'false'}">
        ${avatarHtml(entry.user, entry.sc.avatar, 28)}
        <b>${escapeHtml(entry.user || '用户')}</b>
        <span>${scPrice(entry.sc)}</span>
        <i class="superchat-caret">${icon('chevronDown', 11)}</i>
        <button class="superchat-delete" title="从浮动层撤下（SC 页签仍保留）">${icon('close', 12)}</button>
      </div>
      <div class="superchat-float-text">${escapeHtml(entry.text)}</div>`;
    card.querySelector('.superchat-float-text').style.backgroundColor = bottom;
    const head = card.querySelector('.superchat-float-head');
    const toggle = () => {
      entry.scOpen = !card.classList.contains('expanded');
      card.classList.toggle('expanded', entry.scOpen);
      head.setAttribute('aria-expanded', String(entry.scOpen));
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      toggle();
    });
    card.querySelector('.superchat-delete').addEventListener('click', (event) => {
      event.stopPropagation();
      dismissScFloat(entry);
    });
    card._scEntry = entry;
    return card;
  }
  function renderScFloatLayer(layer, active) {
    if (!layer) return;
    layer.classList.remove('hidden');
    const foldByDefault = state.settings.player.superChatFold !== false;
    const desired = [...active].reverse();
    const existing = new Map();
    for (const child of [...layer.children]) {
      if (child._scEntry) existing.set(child._scEntry, child);
      else child.remove();
    }
    let index = 0;
    for (const entry of desired) {
      let card = existing.get(entry);
      existing.delete(entry);
      if (!card) card = buildScFloatCard(entry, foldByDefault);
      const expanded = entry.scOpen === undefined ? !foldByDefault : Boolean(entry.scOpen);
      card.classList.toggle('expanded', expanded);
      card.querySelector('.superchat-float-head')?.setAttribute('aria-expanded', String(expanded));
      const current = layer.children[index] || null;
      if (card !== current) layer.insertBefore(card, current);
      index += 1;
    }
    for (const node of existing.values()) node.remove();
    while (layer.children.length > desired.length) layer.lastElementChild.remove();
    bindImageFallback(layer);
  }
  function sheetNodes() {
    return { sheet: S.$('sc-sheet'), mask: S.$('sc-sheet-mask') };
  }
  function openScSheet(entry) {
    const { sheet, mask } = sheetNodes();
    if (!sheet || !mask || !useScChatLayer()) return;
    clearTimeout(sheetHideTimer);
    sheetHideTimer = 0;
    sheetEntry = entry;
    setScColors(sheet, entry.sc);
    sheet.innerHTML = `
      <div class="sc-sheet-head">
        ${avatarHtml(entry.user, entry.sc?.avatar, 34)}
        <div class="sc-sheet-who"><b>${escapeHtml(entry.user || '用户')}</b><span>${escapeHtml(entry.sc?.kind === 'guard' ? '舰长 / 钻粉播报' : '醒目留言')}</span></div>
        <span class="sc-sheet-price">${scPrice(entry.sc)}</span>
        <button type="button" class="sc-sheet-close" title="收起" aria-label="收起">${icon('close', 16)}</button>
      </div>
      <div class="sc-sheet-body">${escapeHtml(entry.text || '')}</div>
      <div class="sc-sheet-foot">
        <button type="button" class="sc-sheet-dismiss">撤下这条</button>
      </div>`;
    bindImageFallback(sheet);
    sheet.querySelector('.sc-sheet-close').addEventListener('click', closeScSheet);
    sheet.querySelector('.sc-sheet-dismiss').addEventListener('click', () => {
      closeScSheet();
      dismissScFloat(entry);
    });
    if (!mask.dataset.bound) {
      mask.dataset.bound = '1';
      mask.addEventListener('click', closeScSheet);
    }
    mask.hidden = false;
    sheet.hidden = false;
    requestAnimationFrame(() => {
      if (sheetEntry !== entry) return;
      mask.classList.add('show');
      sheet.classList.add('show');
    });
    if (!sheetKeyHandler) {
      sheetKeyHandler = (event) => {
        if (event.key !== 'Escape' || !sheetEntry) return;
        event.preventDefault();
        event.stopPropagation();
        closeScSheet();
      };
      document.addEventListener('keydown', sheetKeyHandler, true);
    }
    syncScLayerActive();
    sheet.querySelector('.sc-sheet-close')?.focus({ preventScroll: true });
  }
  function closeScSheet() {
    if (!sheetEntry) return;
    const { sheet, mask } = sheetNodes();
    sheetEntry = null;
    clearTimeout(sheetHideTimer);
    sheetHideTimer = 0;
    mask?.classList.remove('show');
    sheet?.classList.remove('show');
    if (sheetKeyHandler) {
      document.removeEventListener('keydown', sheetKeyHandler, true);
      sheetKeyHandler = null;
    }
    syncScLayerActive();
    const finish = () => {
      sheetHideTimer = 0;
      if (sheetEntry) return;
      if (sheet) sheet.hidden = true;
      if (mask) mask.hidden = true;
    };
    const exit = motionDelay(100);
    if (exit) sheetHideTimer = setTimeout(finish, exit);
    else finish();
  }
  function renderScOverlay() {
    const floatLayer = S.$('superchat-float-layer');
    const chatLayer = S.scChatLayer;
    const enabled = Boolean(state.settings.player.superChatOverlay);
    const active = activeScFloats();
    if (sheetEntry && (!enabled || !active.includes(sheetEntry) || !useScChatLayer())) closeScSheet();
    if (!enabled) {
      floatLayer?.classList.add('hidden');
      floatLayer?.replaceChildren();
      clearScLayer(chatLayer);
      return;
    }
    if (useScChatLayer()) {
      floatLayer?.classList.add('hidden');
      floatLayer?.replaceChildren();
      renderScLayer(chatLayer, active);
      return;
    }
    clearScLayer(chatLayer);
    renderScFloatLayer(floatLayer, active);
  }
  function disposeScOverlay() {
    clearTimeout(sheetHideTimer);
    sheetHideTimer = 0;
    if (sheetKeyHandler) {
      document.removeEventListener('keydown', sheetKeyHandler, true);
      sheetKeyHandler = null;
    }
    for (const entry of S.session.scFloats) collapseScCapsule(entry);
    sheetEntry = null;
  }
  Object.assign(S, {
    scTierColors,
    scPrice,
    registerScEntry,
    dropScEntry,
    paintScChatLine,
    clearScTimer,
    removeScMessage,
    scheduleScRemoval,
    clearScFloatTimer,
    addScFloat,
    dismissScFloat,
    scFloatLifetime,
    scheduleScFloatHide,
    purgeExpiredSc,
    renderScOverlay,
    openScSheet,
    closeScSheet,
    disposeScOverlay,
  });
}
