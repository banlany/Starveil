// delay：函数注册与初始化。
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

export function registerDelay(S) {
  function syncToLiveEdge() {
    if (!S.session.playerReady) {
      toast('还没有开始播放', 'info', 2000);
      return;
    }
    if (Number(S.session.delaySec) > 0) {
      toast('正在延迟播放，先关掉延迟再同步', 'info', 2400);
      return;
    }
    const ahead = bufferedAhead();
    if (ahead <= S.SYNC_TARGET + 0.2) {
      toast(`已经在直播进度上，落后约 ${ahead.toFixed(1)} 秒`, 'info', 2000);
      return;
    }
    const target = bufferedEnd() - S.SYNC_TARGET;
    if (!(target > S.video.currentTime)) {
      toast('当前线路缓冲不足，暂时无法前跳', 'info', 2400);
      return;
    }
    S.video.currentTime = target;
    S.playNow();
    toast(`已同步到直播，落后约 ${S.SYNC_TARGET} 秒`, 'info', 2000);
  }
  function setAudioOnlyByUser(on) {
    const next = Boolean(on);
    if (S.session.audioOnlyUser === next) return;
    S.session.audioOnlyUser = next;
    syncAudioOnly();
    if (S.dualPanelBody) S.renderDualPanel();
    toast(next ? '只播放音频，点画面上的标记可恢复' : '已恢复画面', 'info', 2000);
  }
  function syncAudioOnly() {
    const want = S.session.audioOnlyUser;
    // 开着「只播放音频」时小窗必然是一块黑，直接收掉。
    if (want && S.session.dualPip.on) {
      S.session.dualPip.on = false;
      S.applyDualLayout();
    }
    S.page.classList.toggle('is-audio-only', want && !S.dual.state.open);
    if (S.session.audioOnly === want) return;
    S.session.audioOnly = want;
    // 代理按 token 分两套地址（带视频 / 纯音频），换过去必须重新取一次流。
    if (S.session.key) S.refreshStream();
  }
  function bufferedEnd() {
    const ranges = S.video.buffered;
    return ranges && ranges.length ? ranges.end(ranges.length - 1) : 0;
  }
  function bufferedAhead() {
    const ranges = S.video.buffered;
    if (!ranges || !ranges.length) return 0;
    const start = ranges.start(0);
    const end = ranges.end(ranges.length - 1);
    const now = S.video.currentTime < start ? start : S.video.currentTime;
    return Math.max(0, end - now);
  }
  function stopDelayGate() {
    clearInterval(S.session.delayTimer);
    S.session.delayTimer = 0;
    S.session.delayHolding = false;
  }
  function holdForDelay(target) {
    stopDelayGate();
    S.session.delayHolding = true;
    try {
      S.video.pause();
    } catch {
      /* 停不下来就继续等，下一轮还会再压一次 */
    }
    S.setHint({ spinner: true, text: `正在缓冲 ${target.toFixed(1)} 秒（延迟播放）…` });
    let lastEnd = -1;
    let lastGrow = Date.now();
    S.session.delayTimer = setInterval(() => {
      if (S.session.destroyed || !S.session.playerReady) {
        stopDelayGate();
        return;
      }
      const end = bufferedEnd();
      if (end > lastEnd + 0.01) {
        lastEnd = end;
        lastGrow = Date.now();
      } else if (Date.now() - lastGrow > 12000) {
        // 数据根本不来（断流/下播），别一直挂着「正在缓冲」骗人。
        stopDelayGate();
        S.setHint(null);
        return;
      }
      if (bufferedAhead() + 0.05 < target) return;
      stopDelayGate();
      S.setHint(null);
      S.playNow();
      watchDelay(target);
    }, 200);
  }
  function watchDelay(target) {
    stopDelayGate();
    S.session.delayTimer = setInterval(() => {
      if (S.session.destroyed) {
        stopDelayGate();
        return;
      }
      if (S.video.paused || S.video.ended) return;
      const ahead = bufferedAhead();
      if (ahead > 0.4 && ahead < target * 0.5) holdForDelay(target);
    }, 2000);
  }
  function applyDelay(next) {
    const target = Math.max(0, Math.min(S.DELAY_MAX, Math.round((Number(next) || 0) * 10) / 10));
    const previous = Number(S.session.delaySec) || 0;
    S.session.delaySec = target;
    if (!S.session.lines.length) {
      toast(`延迟 ${target.toFixed(1)} 秒，取到流后生效`, 'info', 2200);
      return;
    }
    if (target <= 0) {
      stopDelayGate();
      S.setHint(null);
      // 关掉延迟就是回到直播：缓冲里那一段不要了，直接跳到缓冲边上。
      const ahead = bufferedAhead();
      if (ahead > 1.2) seekInBuffer(S.video, ahead - 0.8);
      if (S.video.paused) S.playNow();
      toast('已关闭延迟播放', 'info', 1600);
      return;
    }
    if (target > previous + 0.05) {
      holdForDelay(target);
      toast(`延迟 ${target.toFixed(1)} 秒`, 'info', 1600);
      return;
    }
    if (target < previous - 0.05) {
      const ahead = bufferedAhead();
      if (ahead > target + 1) seekInBuffer(S.video, ahead - target);
      watchDelay(target);
      toast(`延迟 ${target.toFixed(1)} 秒`, 'info', 1600);
    }
  }
  function openDelayPanel() {
    if (S.delayPanelBody) return;
    const body = document.createElement('div');
    body.className = 'dual-panel';
    S.delayPanelBody = body;
    openModal({
      title: '延迟播放',
      subtitle: '画面比直播慢一点，换来一段抗抖动缓冲',
      width: 470,
      body,
      onClose: () => {
        S.delayPanelBody = null;
      },
    });
    renderDelayPanel();
  }
  function renderDelayPanel() {
    const body = S.delayPanelBody;
    if (!body) return;
    const value = (Number(S.session.delaySec) || 0).toFixed(1);
    body.innerHTML = `
      <div class="dual-block">
        <div class="delay-stepper">
          <button class="btn small" data-step="-1" title="减 1 秒">-1</button>
          <button class="btn small" data-step="-0.1" title="减 0.1 秒">-0.1</button>
          <input class="dual-input dual-offset-input" id="delay-value" type="number"
            min="0" max="${S.DELAY_MAX}" step="0.1" value="${value}" />
          <span class="dual-unit">秒</span>
          <button class="btn small" data-step="0.1" title="加 0.1 秒">+0.1</button>
          <button class="btn small" data-step="1" title="加 1 秒">+1</button>
        </div>
        <p class="dual-tip">0 表示不延迟。设成 N 秒后，画面会比直播慢 N 秒，网络抖动先吃掉这 N 秒缓冲，不会立刻卡。</p>
      </div>
      <div class="dual-row">
        <button class="btn primary small" id="delay-apply">应用</button>
        <button class="btn small" id="delay-off">关闭延迟</button>
      </div>
      <p class="dual-note">延迟靠「先攒够再开播」实现，所以刚打开（或调大）时会先黑屏缓冲一会儿；调小会往前跳过一段画面——直播没有快进。只作用于本直播间，同屏的 B 不受影响。</p>`;
    bindDelayPanel();
  }
  function bindDelayPanel() {
    const body = S.delayPanelBody;
    if (!body) return;
    const input = body.querySelector('#delay-value');
    const clamp = () => {
      const next = Math.max(0, Math.min(S.DELAY_MAX, Math.round((Number(input.value) || 0) * 10) / 10));
      input.value = next.toFixed(1);
      return next;
    };
    for (const button of body.querySelectorAll('.delay-stepper button')) {
      button.addEventListener('click', () => {
        const next = (Number(input.value) || 0) + Number(button.dataset.step);
        input.value = Math.max(0, Math.min(S.DELAY_MAX, Math.round(next * 10) / 10)).toFixed(1);
      });
    }
    input?.addEventListener('blur', clamp);
    input?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      applyDelay(clamp());
    });
    body.querySelector('#delay-apply')?.addEventListener('click', () => applyDelay(clamp()));
    body.querySelector('#delay-off')?.addEventListener('click', () => {
      input.value = '0.0';
      applyDelay(0);
    });
  }
  Object.assign(S, { syncToLiveEdge, setAudioOnlyByUser, syncAudioOnly, bufferedEnd, bufferedAhead, stopDelayGate, holdForDelay, watchDelay, applyDelay, openDelayPanel, renderDelayPanel, bindDelayPanel });
}

export function initDelay(S) {

  // ------------------------------------------------------------ 只播放音频
  // api.play 带 audioOnly，代理层（src-tauri/src/flv.rs 的 AudioOnlyFilter）丢弃视频 tag。

  /// 用户按下的那个开关，只对本次进房有效（退出直播间就恢复画面）。

  /// 本次进房是否需要视频；切换时换代理分支并重取流。

  // ------------------------------------------------------------ 延迟播放
  // 靠先攒够 N 秒缓冲再开播实现，代价是起播较慢、画面落后于直播。

  S.DELAY_MAX = 20;
  // 「立即同步」后保留的缓冲秒数：贴着直播但不至于一断流就卡。
  S.SYNC_TARGET = 1;
  // 同屏「时间偏移」的上限（秒），正负都取这个值。
  S.DUAL_OFFSET_MAX = 20;


  /// 当前播放点之后已缓冲的秒数；时间轴不从 0 起时按缓冲起点计算。


  /// 压住播放，等缓冲攒到 target 秒再放。

  /// 已缓冲不足目标一半时重新压回缓冲。

  /// 改延迟：变大就压住补缓冲，变小就往前跳一段（直播没有快进，跳掉的就看不到了）。

  S.delayPanelBody = null;




  // ------------------------------------------------------------ 同屏播放
  // 默认 B 铺满、A 为可拖动小窗，两路各有独立音量；小窗可关闭，只留 B 的画面与 A 的声音。

  S.dualPanelBody = null;
  S.lastDualError = '';

}
