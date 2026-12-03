// controls：函数注册与初始化。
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

export function registerControls(S) {
  function applyControlDensity() {
    for (const [cls] of S.CONTROL_FADE) S.page.classList.remove(cls);
    if (!IS_MOBILE || !S.pcMid.clientWidth) return;
    // 每收一项重新量一次，放得下就停。
    for (const [cls] of S.CONTROL_FADE) {
      if (S.pcMid.scrollWidth <= S.pcMid.clientWidth + 1) break;
      S.page.classList.add(cls);
    }
  }
  function canAutoHide() {
    if (S.volumeWrap.classList.contains('is-open')) return false;
    // 菜单/弹窗开着时不收：ui-idle 会连光标一起隐藏。
    if (document.querySelector('.menu-overlay:not(.closing)')) return false;
    if (document.querySelector('.modal-overlay')) return false;
    if (S.video.paused && !S.isPlayerFullscreen()) return false;
    return true;
  }
  function wake(fromPress = false) {
    if (fromPress && S.page.classList.contains('ui-idle')) {
      S.wakeClickGuard = true;
      clearTimeout(S.wakeClickTimer);
      // 按下后没有 click（滑动手势）时别把下一次点击也挡掉。
      S.wakeClickTimer = setTimeout(() => { S.wakeClickGuard = false; }, 400);
    }
    S.page.classList.remove('ui-idle');
    clearTimeout(S.session.idleTimer);
    if (S.session.destroyed) return;
    S.session.idleTimer = setTimeout(() => {
      if (canAutoHide()) S.page.classList.add('ui-idle');
    }, S.IDLE_DELAY);
  }
  function setBrightness(value) {
    S.brightness = Math.min(1, Math.max(0.15, value));
    S.gestureDim.style.opacity = String((1 - S.brightness) * 0.85);
  }
  function showHud(text) {
    S.gestureHudText.textContent = text;
    S.gestureHud.classList.add('show');
    clearTimeout(S.hudTimer);
    S.hudTimer = setTimeout(() => S.gestureHud.classList.remove('show'), 900);
  }
  function nudgeVolume(delta) {
    const base = S.video.muted ? 0 : S.video.volume;
    const value = Math.min(1, Math.max(0, base + delta / 100));
    S.video.volume = value;
    S.video.muted = value === 0;
    S.session.lastVolume = value || S.session.lastVolume;
    S.updateVolumeIcon();
    showHud(`音量 ${Math.round(value * 100)}%`);
  }
  function onGestureStart(event) {
    if (!state.settings.live.gesture || event.touches.length !== 1) return;
    if (event.target.closest('.player-controls, .room-topbar, .stage-hint, .pip-close, .sc-float-layer')) {
      return;
    }
    const touch = event.touches[0];
    const rect = S.stage.getBoundingClientRect();
    S.gesture.pending = true;
    S.gesture.active = false;
    S.gesture.x = touch.clientX;
    S.gesture.y = touch.clientY;
    S.gesture.side = touch.clientX - rect.left >= rect.width / 2 ? 'right' : 'left';
    S.gesture.base = S.gesture.side === 'left' ? S.brightness : S.video.muted ? 0 : S.video.volume;
  }
  function onGestureMove(event) {
    if (!S.gesture.pending || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const dx = touch.clientX - S.gesture.x;
    const dy = touch.clientY - S.gesture.y;
    if (!S.gesture.active) {
      if (Math.abs(dy) < 14) return;
      // 横向为主时交还给页面（切页、滚动），别把横向手势吃掉。
      if (Math.abs(dy) < Math.abs(dx) * 1.2) {
        S.gesture.pending = false;
        return;
      }
      S.gesture.active = true;
    }
    // 阻止页面跟着滚：这一步需要非 passive 监听。
    event.preventDefault();
    const rect = S.stage.getBoundingClientRect();
    const delta = -dy / Math.max(160, rect.height * 0.7);
    if (S.gesture.side === 'left') {
      setBrightness(S.gesture.base + delta);
      showHud(`亮度 ${Math.round(S.brightness * 100)}%`);
      return;
    }
    const value = Math.min(1, Math.max(0, S.gesture.base + delta));
    S.video.volume = value;
    S.video.muted = value === 0;
    S.session.lastVolume = value || S.session.lastVolume;
    S.updateVolumeIcon();
    showHud(`音量 ${Math.round(value * 100)}%`);
  }
  function onGestureEnd() {
    S.gesture.pending = false;
    S.gesture.active = false;
  }
  function onWheel(event) {
    if (!state.settings.live.gesture) return;
    event.preventDefault();
    const step = Number(state.settings.live.wheelStep) || 10;
    // 像素模式一格按 100 像素算；行模式一格约 3 行；页模式每次算一格。
    // 触控板一次滑动会拆成多个小事件，累计满一格才动，方向反转时重新计。
    const unit = event.deltaMode === 1 ? 3 : event.deltaMode === 2 ? 1 : 100;
    const delta = event.deltaY / unit;
    if (delta * S.wheelAcc < 0) S.wheelAcc = 0;
    S.wheelAcc += delta;
    const notches = Math.trunc(S.wheelAcc);
    if (!notches) return;
    S.wheelAcc -= notches;
    nudgeVolume(-notches * step);
  }
  Object.assign(S, { applyControlDensity, canAutoHide, wake, setBrightness, showHud, nudgeVolume, onGestureStart, onGestureMove, onGestureEnd, onWheel });
}

export function initControls(S) {

  // ------------------------------------------------------------ 基础 UI

  // 返回：全屏时先退全屏，再从直播间回到一级界面。
  S.$('room-back').addEventListener('click', () => {
    if (S.isPlayerFullscreen()) {
      S.exitPlayerFullscreen();
      return;
    }
    S.ctx.exitRoom();
  });
  // 音量：桌面点击静音、悬停展开滑条；触屏点击在按钮上方弹出竖直滑条。
  S.$('ctrl-volume').addEventListener('click', () => {
    if (IS_MOBILE) {
      S.setVolumePop(!S.volumeWrap.classList.contains('is-open'));
      return;
    }
    S.toggleMute();
  });
  // 点别处收起音量浮层。用捕获阶段，免得被控制条/画面上的别的处理截走。
  document.addEventListener('pointerdown', S.onVolumeOutside, true);
  S.volumeRange.addEventListener('input', () => {
    S.video.volume = Number(S.volumeRange.value) / 100;
    S.video.muted = S.video.volume === 0;
    S.session.lastVolume = S.video.volume || 0.8;
    S.updateVolumeIcon();
    S.wake();
  });
  // 这两个函数带默认参数，直接作监听器会把 Event 当成 anchor 传入，需包一层。
  S.$('ctrl-quality').addEventListener('click', () => S.showQualityMenu());
  S.$('ctrl-line').addEventListener('click', () => S.showLineMenu());
  S.$('ctrl-danmaku').addEventListener('click', () => S.setDanmakuEnabled(!S.session.danmakuEnabled));
  S.$('ctrl-settings').addEventListener('click', S.openQuickSettings);
  // 小窗：拖动改位置、点一下换主次、右上角的 × 收起。
  S.$('pip-close').addEventListener('click', () => S.setDualPip(false));
  S.bindPipDrag(S.video);
  S.bindPipDrag(S.videoB);
  // 舞台尺寸会变（拖聊天栏、进全屏、缩放窗口），小窗按百分比重算位置。
  if (typeof ResizeObserver === 'function') {
    const pipObserver = new ResizeObserver(() => {
      if (S.dual.state.open && S.session.dualPip.on) S.positionDualPip();
    });
    pipObserver.observe(S.stage);
    S.session.pipObserver = pipObserver;
  }
  // 「只播放音频」标记本身是退出入口；阻止冒泡以免触发画面的点击行为。
  S.audioOnlyBadge.addEventListener('click', (event) => {
    event.stopPropagation();
    S.setAudioOnlyByUser(false);
  });
  S.$('ctrl-fullscreen').addEventListener('click', S.toggleFullscreen);
  S.$('ctrl-pip').addEventListener('click', S.togglePip);
  S.$('room-follow').addEventListener('click', S.onFollowClick);
  S.$('footer-follow').addEventListener('click', S.onFollowClick);
  S.$('chat-follow').addEventListener('click', S.onFollowClick);
  S.$('footer-tag').addEventListener('click', S.onTagClick);
  S.$('room-share').addEventListener('click', S.shareRoom);
  S.$('footer-share').addEventListener('click', S.shareRoom);
  S.$('footer-refresh').addEventListener('click', () => S.manualRefreshStream());
  S.$('room-more').addEventListener('click', S.showMoreMenu);
  S.$('chat-collapse').addEventListener('click', () => S.setChatCollapsed(true));
  S.$('chat-expand').addEventListener('click', () => S.setChatCollapsed(false));
  S.$('chat-tabs').addEventListener('click', (event) => {
    const tab = event.target.closest('.chat-tab')?.dataset.tab;
    if (!tab) return;
    S.setChatTab(tab, { slide: true });
  });
  S.chatList.addEventListener('scroll', S.updateChatToBottom, { passive: true });
  // 聊天栏左右滑动切标签，仅移动端：跟手拖动，相邻页签从侧边跟进。
  if (IS_MOBILE) {
    bindHorizontalSwipe(S.chatPane, {
      canStart: () => !S.chatSlide,
      onStart: (direction) => {
        const tab = S.neighbourChatTab(direction);
        if (!tab) return false;
        return S.chatSlideBegin(tab, direction);
      },
      onMove: (dx) => S.chatSlideMove(dx),
      onEnd: (_, commit) => S.chatSlideSettle(commit),
      onCancel: () => S.chatSlideSettle(false),
    });
  }
  S.chatToBottom.addEventListener('click', () => S.scrollChatToBottom());
  S.composer.addEventListener('submit', S.submitDanmaku);
  S.updateComposer();
  S.IDLE_DELAY = 2800;
  // 自动收起后的第一次按下只唤出控件，这次 click 不能落到刚恢复的按钮上。
  S.wakeClickGuard = false;
  S.wakeClickTimer = 0;

  /// 当前是否允许收起顶部浮层与底部控制条：有浮层或弹窗挡着、或窗口态暂停时不收。

  /// 记一次操作：立刻恢复上下控件，并重排空闲定时器。

  // 按下类事件才需要挡穿透；鼠标移动与滚轮唤醒后按钮照常可点。
  S.onActivity = (event) => S.wake(event.type === 'touchstart' || event.type === 'mousedown');
  S.stageEvents = ['mousemove', 'mousedown', 'touchstart', 'wheel'];
  for (const name of S.stageEvents) S.page.addEventListener(name, S.onActivity, { passive: true });
  // 捕获阶段早于按钮自己的监听：touchstart 唤醒后同一次 click 不再触发按钮。
  S.page.addEventListener('click', (event) => {
    if (!S.wakeClickGuard) return;
    S.wakeClickGuard = false;
    clearTimeout(S.wakeClickTimer);
    if (!event.target.closest?.('.player-controls, .room-topbar, .chat-expand')) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  // ------------------------------------------------------------ 亮度 / 音量

  // 左半屏上下滑调亮度，右半屏调音量。只在触屏上启用，鼠标拖动会误触。
  S.gestureDim = S.$('gesture-dim');
  S.gestureHud = S.$('gesture-hud');
  S.gestureHudText = S.gestureHud.querySelector('span');
  S.gesture = { pending: false, active: false, x: 0, y: 0, side: 'right', base: 0 };
  S.hudTimer = 0;
  S.brightness = 1;



  /// 按百分比改音量并给出提示，滚轮与方向键共用。




  // 桌面没有触屏手势，改用滚轮调音量：按滚轮「咔哒」的格数步进，与滚动距离无关。
  S.wheelAcc = 0;

  if (IS_MOBILE) {
    S.stage.addEventListener('touchstart', S.onGestureStart, { passive: true });
    S.stage.addEventListener('touchmove', S.onGestureMove, { passive: false });
    S.stage.addEventListener('touchend', S.onGestureEnd, { passive: true });
    S.stage.addEventListener('touchcancel', S.onGestureEnd, { passive: true });
  } else {
    S.stage.addEventListener('wheel', S.onWheel, { passive: false });
  }

  // ------------------------------------------------------------ 弹幕渲染

  // 弹幕渲染由自研引擎接管；需在容器有尺寸后再创建。
}
