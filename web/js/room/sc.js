// SC 列表、悬浮层与撤下计时。

import { icon } from '../ui/icons.js';
import { state } from '../data/store/index.js';
import { avatarHtml, bindImageFallback, escapeHtml } from '../ui/components/index.js';
import * as cfg from './config.js';
const { SC_FLOAT_MIN_MS, SC_PRICE_FULL, SC_FLOAT_MAX_DEFAULT } = cfg;

export function registerSc(S) {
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
  function paintScChatLine(line, sc) {
    const { top, bottom } = scTierColors(sc);
    line.style.setProperty('--sc-bg', top);
    line.style.setProperty('--sc-bg-strong', bottom);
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
  function addScFloat(entry) {
    if (!entry.sc || entry.historical || entry.floatDismissed) return;
    if (!S.session.scFloats.includes(entry)) S.session.scFloats.push(entry);
  }
  function dropScFloat(entry) {
    clearScFloatTimer(entry);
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
    const deadline = lifetime ? Date.now() + lifetime : end;
    entry.floatUntil = deadline;
    if (!deadline) return;
    const delay = deadline - Date.now();
    if (delay <= 0) {
      expireScFloat(entry);
      return;
    }
    S.session.scFloatTimers.set(
      entry,
      setTimeout(() => expireScFloat(entry), Math.min(delay, 24 * 60 * 60 * 1000))
    );
  }
  function purgeExpiredSc() {
    if (!state.settings.player.superChatAutoRemove) return;
    const now = Date.now();
    for (const entry of [...S.session.scMessages]) {
      const end = Number(entry.sc.end_time) || 0;
      if (end > 0 && end * 1000 <= now) removeScMessage(entry);
    }
  }
  function renderScOverlay() {
    const layer = S.$('superchat-float-layer');
    if (!layer) return;
    layer.innerHTML = '';
    const enabled = Boolean(state.settings.player.superChatOverlay);
    layer.classList.toggle('hidden', !enabled);
    if (!enabled) return;
    // 老设置里没有这个键：缺省按折叠处理，别让老用户升级后突然糊一屏。
    const foldByDefault = state.settings.player.superChatFold !== false;
    const now = Date.now();
    // 屏上的卡独立于 SC 面板：面板里归档了，这里仍按自己的时间挂着。
    const active = S.session.scFloats.filter(
      (entry) => !entry.floatDismissed && (!entry.floatUntil || entry.floatUntil > now)
    );
    // DOM 倒着放：CSS 是 `column-reverse`，最新的排在最下面，超出高度时老的先被裁掉。
    for (const entry of [...active].reverse()) {
      const { top, bottom } = scTierColors(entry.sc);
      const card = document.createElement('div');
      // 手动切换过的听 `scOpen`，没动过的跟随默认状态（改设置时屏上的卡会立刻跟着变）。
      const expanded = entry.scOpen === undefined ? !foldByDefault : Boolean(entry.scOpen);
      card.className = `superchat-float-card${expanded ? ' expanded' : ''}`;
      card.dataset.end = String(entry.sc.end_time ?? '');
      card.style.backgroundColor = top;
      card.innerHTML = `
        <div class="superchat-float-head" role="button" tabindex="0" title="展开 / 收起" aria-expanded="${expanded ? 'true' : 'false'}">
          ${avatarHtml(entry.user, entry.sc.avatar, 28)}
          <b>${escapeHtml(entry.user || 'B 站用户')}</b>
          <span>¥${Number(entry.sc.price) || 0}</span>
          <i class="superchat-caret">${icon('chevronDown', 11)}</i>
          <button class="superchat-delete" title="从浮动层撤下（SC 页签仍保留）">${icon('close', 12)}</button>
        </div>
        <div class="superchat-float-text">${escapeHtml(entry.text)}</div>`;
      card.querySelector('.superchat-float-text').style.backgroundColor = bottom;
      const head = card.querySelector('.superchat-float-head');
      // 展开状态记在 entry 上：新 SC 进来会整层重画，不记的话已经展开的会又缩回去。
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
        // 只撤浮动层：SC 页签那条要用户自己点 × 才进历史。
        dismissScFloat(entry);
      });
      layer.appendChild(card);
    }
    bindImageFallback(layer);
  }
  Object.assign(S, { scTierColors, paintScChatLine, clearScTimer, removeScMessage, scheduleScRemoval, clearScFloatTimer, addScFloat, dismissScFloat, scFloatLifetime, scheduleScFloatHide, purgeExpiredSc, renderScOverlay });
}
