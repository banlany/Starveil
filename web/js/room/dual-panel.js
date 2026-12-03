// dual-panel：函数注册与初始化。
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

export function registerDualPanel(S) {
  function openDualPanel() {
    if (S.dualPanelBody) return;
    const body = document.createElement('div');
    body.className = 'dual-panel';
    S.dualPanelBody = body;
    openModal({
      title: '同屏播放',
      subtitle: 'B 出画面，A 出声音和小窗',
      width: 470,
      body,
      onClose: () => {
        S.dualPanelBody = null;
      },
    });
    renderDualPanel();
  }
  function dualTip() {
    const current = S.dual.state;
    if (current.error) return current.error;
    if (current.loading) return '正在载入 B…';
    if (current.open) {
      const name = PLATFORM_META[current.platform]?.name || '外部流';
      return `画面来自「${current.title || 'B'}」 · ${name}`;
    }
    return '填直播间链接、房间号，或者直接粘 .flv / .m3u8 地址。没载入成功不会改动当前直播间。';
  }
  function renderDualPanel() {
    const body = S.dualPanelBody;
    if (!body) return;
    const current = S.dual.state;
    const source = S.session.danmakuSource;
    const canUseB = Boolean(current.key && current.detail?.live);
    const offset = (Number(S.session.dualOffset) || 0).toFixed(1);
    // 滑块显示的就是实际音量：静音等价于 0，不再单列静音按钮。
    const volA = Math.round((S.video.muted ? 0 : S.video.volume) * 100);
    const volB = Math.round((S.videoB.muted ? 0 : S.videoB.volume) * 100);
    const pipOn = S.session.dualPip.on;
    body.innerHTML = `
      <div class="dual-block">
        <div class="dual-input-row">
          <input class="dual-input" id="dual-input" placeholder="直播间链接、房间号或流地址"
            value="${escapeHtml(S.session.dualInput || '')}" />
          <button class="btn primary small" id="dual-load"${current.loading ? ' disabled' : ''}>${current.open ? '切换' : '载入'}</button>
        </div>
        <p class="dual-tip${current.error ? ' is-error' : ''}">${escapeHtml(dualTip())}</p>
      </div>
      <div class="dual-block">
        <span class="dual-row-label">声音</span>
        <div class="dual-volumes">
          <div class="dual-volume">
            <span class="dual-vol-tag">A</span>
            <input type="range" class="dual-range" id="dual-vol-a" min="0" max="100" step="1"
              value="${volA}" aria-label="A 的音量" />
            <span class="dual-vol-num" id="dual-vol-a-num">${volA}</span>
          </div>
          <div class="dual-volume">
            <span class="dual-vol-tag">B</span>
            <input type="range" class="dual-range" id="dual-vol-b" min="0" max="100" step="1"
              value="${volB}" aria-label="B 的音量"${current.open ? '' : ' disabled'} />
            <span class="dual-vol-num" id="dual-vol-b-num">${current.open ? volB : '—'}</span>
          </div>
        </div>
        <span class="dual-row-hint">A 的音量就是底部控制条那个，B 是单独的</span>
      </div>
      <div class="dual-row">
        <span class="dual-row-label">A 小窗</span>
        <div class="dual-choices">
          <button class="dual-choice" data-pip="on" aria-pressed="${pipOn}"${current.open ? '' : ' disabled'}>开启</button>
          <button class="dual-choice" data-pip="off" aria-pressed="${!pipOn}"${current.open ? '' : ' disabled'}>关闭</button>
        </div>
        <span class="dual-row-hint">${
          current.open
            ? (S.session.dualFlip ? 'A 在主画面，B 在小窗' : '拖动可移动，点一下和主画面互换')
            : '载入 B 之后可用'
        }</span>
      </div>
      <div class="dual-row">
        <span class="dual-row-label">弹幕</span>
        <div class="dual-choices">
          <button class="dual-choice" data-source="a" aria-pressed="${source === 'a'}">只看 A</button>
          <button class="dual-choice" data-source="b" aria-pressed="${source === 'b'}"${canUseB ? '' : ' disabled'}>只看 B</button>
        </div>
        <span class="dual-row-hint">${canUseB ? '同一时刻只连一路，切换会重连' : 'B 没有可用的弹幕'}</span>
      </div>
      <div class="dual-block">
        <span class="dual-row-label">时间偏移</span>
        <div class="delay-stepper">
          <button class="btn small" data-offset-step="-1" title="减 1 秒">-1</button>
          <button class="btn small" data-offset-step="-0.1" title="减 0.1 秒">-0.1</button>
          <input class="dual-input dual-offset-input" id="dual-offset" type="number"
            min="${-S.DUAL_OFFSET_MAX}" max="${S.DUAL_OFFSET_MAX}" step="0.1" value="${offset}" />
          <span class="dual-unit">秒</span>
          <button class="btn small" data-offset-step="0.1" title="加 0.1 秒">+0.1</button>
          <button class="btn small" data-offset-step="1" title="加 1 秒">+1</button>
        </div>
        <div class="dual-row">
          <button class="btn small" id="dual-apply"${current.open ? '' : ' disabled'}>应用</button>
          <span class="dual-row-hint">正数 B 慢，负数 A 慢；只落在已缓冲的范围内，最多 ${S.DUAL_OFFSET_MAX} 秒</span>
        </div>
      </div>
      ${current.open ? '<button class="btn dual-close" id="dual-close">关闭同屏，恢复 A 的画面</button>' : ''}`;
    bindDualPanel();
  }
  function bindDualPanel() {
    const body = S.dualPanelBody;
    if (!body) return;
    const input = body.querySelector('#dual-input');
    input?.addEventListener('input', () => {
      S.session.dualInput = input.value;
    });
    input?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      loadDual();
    });
    body.querySelector('#dual-load')?.addEventListener('click', loadDual);
    // 音量滑块：A 直接改 video.volume，B 走 dual.setVolume。
    const volA = body.querySelector('#dual-vol-a');
    volA?.addEventListener('input', () => {
      const value = Number(volA.value) / 100;
      S.video.volume = value;
      S.video.muted = value === 0;
      if (value > 0) S.session.lastVolume = value;
      S.updateVolumeIcon();
      const num = body.querySelector('#dual-vol-a-num');
      if (num) num.textContent = String(Math.round(value * 100));
    });
    const volB = body.querySelector('#dual-vol-b');
    volB?.addEventListener('input', () => {
      const value = Number(volB.value) / 100;
      S.session.dualVolumeB = value;
      S.dual.setVolume(value);
      const num = body.querySelector('#dual-vol-b-num');
      if (num) num.textContent = String(Math.round(value * 100));
      // B 拖到 0 之后小窗还亮着会很奇怪，不用管画面，声音关掉就行。
    });
    for (const button of body.querySelectorAll('.dual-choice[data-pip]')) {
      button.addEventListener('click', () => setDualPip(button.dataset.pip === 'on'));
    }
    for (const button of body.querySelectorAll('.dual-choice[data-source]')) {
      button.addEventListener('click', () => S.switchDanmakuSource(button.dataset.source));
    }
    // 时间偏移：步进按钮 + 输入框，和「延迟播放」同一套控件。
    const offsetInput = body.querySelector('#dual-offset');
    const clampOffset = () => {
      const next = Math.max(
        -S.DUAL_OFFSET_MAX,
        Math.min(S.DUAL_OFFSET_MAX, Math.round((Number(offsetInput?.value) || 0) * 10) / 10)
      );
      if (offsetInput) offsetInput.value = next.toFixed(1);
      return next;
    };
    for (const button of body.querySelectorAll('[data-offset-step]')) {
      button.addEventListener('click', () => {
        const next = (Number(offsetInput?.value) || 0) + Number(button.dataset.offsetStep);
        if (offsetInput) {
          offsetInput.value = Math.max(
            -S.DUAL_OFFSET_MAX,
            Math.min(S.DUAL_OFFSET_MAX, Math.round(next * 10) / 10)
          ).toFixed(1);
        }
      });
    }
    offsetInput?.addEventListener('blur', clampOffset);
    offsetInput?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      S.applyDualOffset(clampOffset());
    });
    body.querySelector('#dual-apply')?.addEventListener('click', () => S.applyDualOffset(clampOffset()));
    body.querySelector('#dual-close')?.addEventListener('click', closeDual);
  }
  async function loadDual() {
    const value = String(S.session.dualInput || '').trim();
    if (!value) {
      toast('先填写 B 的链接或地址');
      return;
    }
    try {
      await S.dual.open(value, { currentPlatform: S.session.platform, muted: S.session.dualVolumeB <= 0 });
      if (S.session.destroyed) return;
      if (!S.dual.state.open) {
        renderDualPanel();
        return;
      }
      // 默认 B 铺满、A 缩成小窗。小窗要 A 的画面，先把「只播放音频」关掉。
      S.session.dualFlip = false;
      S.session.dualPip.on = true;
      ensureAHasVideo();
      applyDualLayout();
      // B 用自己那份音量，不跟随 A：两路同时出声时必须能分别调。
      S.dual.setVolume(S.session.dualVolumeB);
      S.session.dualOffset = 0;
      S.session.dualDelayA = 0;
      S.session.dualDelayB = 0;
      S.syncAudioOnly();
      renderDualPanel();
      // 弹幕正连在 B 上时换了房间，重新连到新的 key。
      if (S.session.danmakuSource === 'b') await S.switchDanmakuSource('b', { force: true });
    } catch (error) {
      toast(`载入 B 失败：${error}`, 'error');
      renderDualPanel();
    }
  }
  function closeDual() {
    if (!S.dual.state.open) {
      renderDualPanel();
      return;
    }
    S.dual.close();
    S.session.dualFlip = false;
    applyDualLayout();
    S.session.dualOffset = 0;
    S.session.dualDelayA = 0;
    S.session.dualDelayB = 0;
    // 弹幕还连在 B 上时先交回 A，否则关闭后聊天栏无数据。
    if (S.session.danmakuSource === 'b') S.switchDanmakuSource('a');
    // 关掉同屏能不能恢复画面，取决于「只播放音频」那个开关还在不在。
    S.syncAudioOnly();
    renderDualPanel();
  }
  function applyDualLayout() {
    const active = S.dual.state.open;
    const pipOn = active && S.session.dualPip.on;
    S.page.classList.toggle('is-dual', active);
    const close = S.$('pip-close');
    if (close) close.hidden = !pipOn;
    for (const el of [S.video, S.videoB]) el.classList.remove('is-main', 'is-pip', 'is-hidden');
    if (!active) {
      clearPipStyle();
      return;
    }
    S.applyScaleMode(state.settings.player.scaleMode);
    // flip=true 是 A 主 B 小；默认反过来。
    const mainEl = S.session.dualFlip ? S.video : S.videoB;
    const pipEl = S.session.dualFlip ? S.videoB : S.video;
    // 换主次时清掉小窗残留的 inline 尺寸与位置。
    clearPipStyle();
    mainEl.classList.add('is-main');
    if (pipOn) {
      pipEl.classList.add('is-pip');
      positionDualPip();
    } else {
      pipEl.classList.add('is-hidden');
    }
  }
  function pipBox() {
    const rect = S.stage.getBoundingClientRect();
    // 26% 宽在小窗口下会太窄，150px 兜底；上限 45%，别把主画面挡死。
    const width = Math.round(Math.min(Math.max(rect.width * 0.26, 150), rect.width * 0.45));
    const height = Math.round((width * 9) / 16);
    const maxX = Math.max(0, rect.width - width);
    const maxY = Math.max(0, rect.height - height);
    const x = S.session.dualPip.x == null
      ? Math.max(0, maxX - 12)
      : Math.min(Math.max(0, S.session.dualPip.x * rect.width), maxX);
    const y = S.session.dualPip.y == null
      ? Math.max(0, maxY - 12)
      : Math.min(Math.max(0, S.session.dualPip.y * rect.height), maxY);
    return { rect, width, height, x, y, maxX, maxY };
  }
  function positionDualPip() {
    if (!S.dual.state.open || !S.session.dualPip.on) return;
    const el = S.session.dualFlip ? S.videoB : S.video;
    const box = pipBox();
    el.style.width = `${box.width}px`;
    el.style.height = `${box.height}px`;
    el.style.left = `${box.x}px`;
    el.style.top = `${box.y}px`;
    placePipClose(box.x, box.y, box.width);
  }
  function placePipClose(x, y, width) {
    const close = S.$('pip-close');
    if (!close) return;
    close.style.left = `${x + width - 30}px`;
    close.style.top = `${y + 6}px`;
  }
  function clearPipStyle() {
    for (const el of [S.video, S.videoB]) {
      el.style.width = '';
      el.style.height = '';
      el.style.left = '';
      el.style.top = '';
    }
  }
  function toggleDualFlip() {
    if (!S.dual.state.open) return;
    S.session.dualFlip = !S.session.dualFlip;
    applyDualLayout();
    renderDualPanel();
  }
  function setDualPip(on) {
    const next = Boolean(on);
    if (S.session.dualPip.on === next) return;
    S.session.dualPip.on = next;
    if (next) {
      // 重新打开小窗时回到「B 主 A 小」这个默认摆法。
      S.session.dualFlip = false;
      ensureAHasVideo();
    }
    applyDualLayout();
    renderDualPanel();
  }
  function ensureAHasVideo() {
    if (!S.session.audioOnlyUser) return;
    S.session.audioOnlyUser = false;
    S.syncAudioOnly();
    toast('A 的小窗需要画面，已关闭「只播放音频」', 'info', 2600);
  }
  function bindPipDrag(el) {
    let drag = null;
    let tapTimer = 0;
    let lastTapAt = 0;
    el.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      if (!S.dual.state.open || !S.session.dualPip.on) return;
      // 只有当前小窗那一方可拖；主画面上的拖动留给控制条唤醒。
      if (el !== (S.session.dualFlip ? S.videoB : S.video)) return;
      const box = pipBox();
      drag = {
        id: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        left: box.x,
        top: box.y,
        box,
        moved: false,
      };
      el.classList.add('is-dragging');
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        /* 忽略 */
      }
      event.preventDefault();
    });
    el.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      const x = Math.min(Math.max(0, drag.left + dx), drag.box.maxX);
      const y = Math.min(Math.max(0, drag.top + dy), drag.box.maxY);
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      placePipClose(x, y, drag.box.width);
    });
    const finish = (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const moved = drag.moved;
      const box = drag.box;
      drag = null;
      el.classList.remove('is-dragging');
      try {
        el.releasePointerCapture(event.pointerId);
      } catch {
        /* 忽略 */
      }
      if (!moved) {
        const now = performance.now();
        if (now - lastTapAt < 320) {
          // 第二击：撤掉待定的互换，切全屏。
          lastTapAt = 0;
          clearTimeout(tapTimer);
          tapTimer = 0;
          S.toggleFullscreen();
          return;
        }
        lastTapAt = now;
        clearTimeout(tapTimer);
        tapTimer = setTimeout(() => {
          tapTimer = 0;
          toggleDualFlip();
        }, 240);
        return;
      }
      S.session.dualPip.x = (parseFloat(el.style.left) || 0) / (box.rect.width || 1);
      S.session.dualPip.y = (parseFloat(el.style.top) || 0) / (box.rect.height || 1);
    };
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', () => {
      if (!drag) return;
      drag = null;
      el.classList.remove('is-dragging');
    });
  }
  function renderDualState() {
    if (S.dualPanelBody) renderDualPanel();
    const error = S.dual.state.error;
    if (error && error !== S.lastDualError) {
      S.lastDualError = error;
      toast(error, 'error');
    }
    if (!error) S.lastDualError = '';
  }
  Object.assign(S, { openDualPanel, dualTip, renderDualPanel, bindDualPanel, loadDual, closeDual, applyDualLayout, pipBox, positionDualPip, placePipClose, clearPipStyle, toggleDualFlip, setDualPip, ensureAHasVideo, bindPipDrag, renderDualState });
}

export function initDualPanel(S) {






  /// 同屏布局由 class 切换，不移动 DOM（移动会掉源）。

  /// 小窗位置与大小：x/y 为左上角占舞台的百分比。


  /// 关闭按钮钉在小窗右上角。它是舞台的直接子元素（video 不能有子元素）。


  /// 点小窗 = 和主画面互换。


  /// 小窗要真有画面，A 就不能是纯音频流：把这个开关关掉，重取带视频的地址。

  /// 拖动 + 点击：位移小于 4px 视为点击；单击互换延迟 240ms 以避让双击全屏。

  /// B 的状态变化：面板开着就重画；错误除了写面板，也弹一次（面板常常是关着的）。

  /// 换一路弹幕：后端只有一个槽位，先停旧的再连新的。
}
