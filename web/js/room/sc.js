// sc：函数注册与初始化。
// 直播间：mpegts 播放、滚动弹幕、聊天面板、清晰度/线路、全屏。
import { api, canonicalImage, formatOnline, normalizePlatform, roomUrl } from '../api.js';
import { createDanmakuLayer } from '../danmaku/index.js';
import { DANMAKU_PRESETS, FPS_OPTIONS, PERF_OPTIONS } from '../danmaku/config.js';
import { signDouyinDanmaku } from '../douyin-sign-bridge.js';
import { expandDouyinEmoticons } from '../douyin-emoji.js';
import { plainEmoticonText } from '../danmaku/emoticon-text.js';
import { createDualPlayback, seekInBuffer } from '../dual-player.js';
import { BUFFER_PRESETS, flvBufferOptions, hlsBufferOptions } from '../player-buffer.js';
import { icon, PLATFORM_META, platformIcon } from '../icons.js';
import { IS_MOBILE } from '../platform.js';
import { openFontPicker, fontLabelOf } from '../font-picker.js';
import { bindHorizontalSwipe } from '../swipe.js';
import {
  addWatchTime,
  DEFAULT_SETTINGS,
  isFollowing,
  loadFollow,
  loadLogin,
  recordHistory,
  saveSettings,
  state,
  toggleFollow,
  touchFollowVisit,
  updateFollow,
} from '../store.js';
import {
  avatarHtml,
  bindImageFallback,
  confirmDialog,
  escapeHtml,
  openMenu,
  openModal,
  promptDialog,
  toast,
} from '../ui.js';
import { currentMotion, motionDelay } from '../motion.js';

import * as cfg from './config.js';
import { presetChoices, fixedChoices, platformBadge } from './format.js';
const { MAX_MESSAGES, QUALITY_KEY, REFRESH_INFO_INTERVAL, SC_BACKFILL_MIN_MS, SC_FLOAT_MIN_MS, SC_PRICE_FULL, SC_FLOAT_MAX_CHOICES, SC_FLOAT_MAX_DEFAULT, CS_PRESETS, SCALE_MODES } = cfg;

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
    clearScFloatTimer(entry);
    S.session.scMessages = S.session.scMessages.filter((item) => item !== entry);
    S.session.scHistory.unshift({ ...entry, endedAt: Date.now(), reason });
    if (S.session.scHistory.length > 200) S.session.scHistory.pop();
    const counter = S.$('sc-count');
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
  function dismissScFloat(entry) {
    clearScFloatTimer(entry);
    entry.floatDismissed = true;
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
  function scheduleScFloatHide(entry) {
    clearScFloatTimer(entry);
    // 手动关闭过的卡不再恢复。
    if (entry.floatDismissed) return;
    const lifetime = entry.sc && !entry.historical ? scFloatLifetime(entry.sc) : 0;
    if (!lifetime) {
      // 不做额外限制时回到平台到期时间；已过期的保持撤下。
      const end = Number(entry.sc?.end_time) || 0;
      if (end > 0 && end * 1000 <= Date.now()) return;
      entry.floatUntil = 0;
      return;
    }
    // 已撤下的卡不因设置变化重新出现。
    if (entry.floatUntil && entry.floatUntil <= Date.now()) return;
    const until = Date.now() + lifetime;
    entry.floatUntil = until;
    S.session.scFloatTimers.set(
      entry,
      setTimeout(() => {
        S.session.scFloatTimers.delete(entry);
        renderScOverlay();
      }, Math.min(lifetime, 24 * 60 * 60 * 1000))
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
    const layer = S.$('sc-float-layer');
    if (!layer) return;
    layer.innerHTML = '';
    const enabled = Boolean(state.settings.player.superChatOverlay);
    layer.classList.toggle('hidden', !enabled);
    if (!enabled) return;
    // 老设置里没有这个键：缺省按折叠处理，别让老用户升级后突然糊一屏。
    const foldByDefault = state.settings.player.superChatFold !== false;
    const now = Date.now();
    const active = S.session.scMessages.filter(
      (entry) =>
        !entry.historical &&
        !entry.floatDismissed &&
        (!entry.floatUntil || entry.floatUntil > now)
    );
    // DOM 倒着放：CSS 是 `column-reverse`，最新的排在最下面，超出高度时老的先被裁掉。
    for (const entry of [...active].reverse()) {
      const { top, bottom } = scTierColors(entry.sc);
      const card = document.createElement('div');
      // 手动切换过的听 `scOpen`，没动过的跟随默认状态（改设置时屏上的卡会立刻跟着变）。
      const expanded = entry.scOpen === undefined ? !foldByDefault : Boolean(entry.scOpen);
      card.className = `sc-float-card${expanded ? ' expanded' : ''}`;
      card.dataset.end = String(entry.sc.end_time ?? '');
      card.style.backgroundColor = top;
      card.innerHTML = `
        <div class="sc-float-head" role="button" tabindex="0" title="展开 / 收起" aria-expanded="${expanded ? 'true' : 'false'}">
          ${avatarHtml(entry.user, entry.sc.avatar, 28)}
          <b>${escapeHtml(entry.user || 'B 站用户')}</b>
          <span>¥${Number(entry.sc.price) || 0}</span>
          <i class="sc-caret">${icon('chevronDown', 11)}</i>
          <button class="sc-delete" title="从浮动层撤下（SC 页签仍保留）">${icon('close', 12)}</button>
        </div>
        <div class="sc-float-text">${escapeHtml(entry.text)}</div>`;
      card.querySelector('.sc-float-text').style.backgroundColor = bottom;
      const head = card.querySelector('.sc-float-head');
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
      card.querySelector('.sc-delete').addEventListener('click', (event) => {
        event.stopPropagation();
        // 只撤浮动层：SC 页签那条要用户自己点 × 才进历史。
        dismissScFloat(entry);
      });
      layer.appendChild(card);
    }
    bindImageFallback(layer);
  }
  Object.assign(S, { scTierColors, paintScChatLine, clearScTimer, removeScMessage, scheduleScRemoval, clearScFloatTimer, dismissScFloat, scFloatLifetime, scheduleScFloatHide, purgeExpiredSc, renderScOverlay });
}

export function initSc(S) {

  /// 聊天区 SC 行：把两个档位色写成 CSS 变量，深浅主题的配色由 room.css 决定。


  /// 从“正在显示”的 SC 里移除，并归档到历史 SC（带结束时间与原因）。



  /// 悬浮层的 ×：只撤这一张浮动卡，SC 列表与历史不受影响。

  /// 浮动卡停留时长（毫秒）。关闭均衡化返回 0，交给平台到期时间。
  /// 开启时只看金额：按对数曲线落在 [下限, 上限]，低价 SC 不会一闪而过。

  /// 安排浮动卡撤下时间；只影响悬浮层，SC 页签仍按平台到期时间。


  /// SC 悬浮层：按时间堆叠，展开状态记在 `entry.scOpen`。
  /// 历史 SC 与手动关闭的卡不进入。

}
