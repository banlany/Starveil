// playback：函数注册与初始化。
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

export function registerPlayback(S) {
  function destroyPlayer() {
    // 换线/重连会先把旧播放器拆掉，这里先结算这一段观看时长。
    stopWatchClock();
    // 延迟播放的攒缓冲循环跟着播放器一起停，否则换线后它还在数旧缓冲。
    S.stopDelayGate();
    if (S.session.player) {
      try {
        if (S.session.playerProtocol === 'hls') {
          // hls.js 只认 destroy()；mpegts 的 unload/detach 它没有。
          S.session.player.destroy();
        } else {
          S.session.player.pause();
          S.session.player.unload();
          S.session.player.detachMediaElement();
          S.session.player.destroy();
        }
      } catch {
        /* 忽略销毁异常 */
      }
      S.session.player = null;
    } else if (S.session.playerProtocol === 'native-hls') {
      // 原生 HLS（iOS/Safari 路线）没实例可销毁，清掉 src 释放解码器。
      try {
        S.video.removeAttribute('src');
        S.video.load();
      } catch {
        /* 忽略 */
      }
    }
    S.session.playerProtocol = '';
    S.session.playerReady = false;
    S.session.bytesLoaded = 0;
    // 断开期间不再累计已观看时长，重连出画后由 playing 重新计时。
    S.session.playStartedAt = 0;
  }
  function startWatchClock() {
    if (S.session.destroyed || S.session.watchSince) return;
    S.session.watchSince = Date.now();
  }
  function flushWatch() {
    if (S.session.watchPending < 1000) return;
    const value = S.session.watchPending;
    S.session.watchPending = 0;
    addWatchTime(S.session.platform, S.session.roomId, value);
  }
  function stopWatchClock() {
    if (S.session.watchSince) {
      const delta = Date.now() - S.session.watchSince;
      S.session.watchSince = 0;
      if (delta > 0) S.session.watchPending += delta;
    }
    flushWatch();
  }
  function tickWatchClock() {
    if (S.session.watchSince) {
      const now = Date.now();
      S.session.watchPending += now - S.session.watchSince;
      S.session.watchSince = now;
    }
    flushWatch();
  }
  function pauseUiTimers() {
    for (const name of ['clockTimer', 'scSweep', 'infoTimer', 'watchTimer']) {
      if (!S.session[name]) continue;
      clearInterval(S.session[name]);
      S.session[name] = 0;
    }
  }
  function resumeUiTimers() {
    if (S.session.destroyed) return;
    if (!S.session.clockTimer) {
      S.updateClock();
      S.session.clockTimer = setInterval(S.updateClock, 1000);
    }
    if (!S.session.scSweep) S.session.scSweep = setInterval(S.purgeExpiredSc, 1000);
    if (!S.session.infoTimer) S.session.infoTimer = setInterval(S.refreshRoomInfo, REFRESH_INFO_INTERVAL);
    if (!S.session.watchTimer) S.session.watchTimer = setInterval(tickWatchClock, 30000);
  }
  function scheduleReconnect() {
    if (S.session.reconnecting) return true;
    if (S.session.errorRetries >= 3) return false;
    S.session.errorRetries += 1;
    S.session.reconnecting = true;
    const attempt = S.session.errorRetries;
    setTimeout(() => {
      if (S.session.destroyed) return;
      S.session.reconnecting = false;
      toast(attempt === 1 ? '直播流断开，正在重连…' : `正在第 ${attempt} 次重连…`);
      refreshStream();
    }, 700 * attempt);
    return true;
  }
  function startStreamRenew(expiresIn) {
    clearTimeout(S.session.renewTimer);
    S.session.renewTimer = 0;
    if (S.session.platform !== 'douyu') return;
    const lifetime = Number(expiresIn) > 0 ? Number(expiresIn) : S.STREAM_RENEW_FALLBACK_S;
    const delay = Math.max(30, lifetime - S.STREAM_RENEW_LEAD_S) * 1000;
    S.session.renewTimer = setTimeout(async () => {
      S.session.renewTimer = 0;
      if (S.session.destroyed) return;
      let nextExpires = expiresIn;
      try {
        // 续签需带同一个 audioOnly，保持代理条目一致。
        const payload = await api.play(S.session.key, S.session.qualityIndex, {
          audioOnly: S.session.audioOnly,
          forceHttps: state.settings.player.forceHttps,
        });
        if (S.session.destroyed) return;
        const lines = buildLines(payload);
        if (lines.length) {
          S.session.lines = lines;
          S.session.headers = payload.headers || S.session.headers;
          if (S.session.lineIndex >= lines.length) S.session.lineIndex = 0;
        }
        // 新地址的有效期可能和上一份不同（登录后更长），按最新的排下一轮。
        if (Number(payload?.expires_in) > 0) nextExpires = Number(payload.expires_in);
      } catch {
        /* 续签失败不打扰用户：代理那边旧连接还能撑一会儿，下次刷新会再来 */
      }
      // 无论这次成没成都要排下一轮，否则一次网络抖动就再也不会续签了。
      if (!S.session.destroyed) startStreamRenew(nextExpires);
    }, delay);
  }
  function onLineError(detail) {
    if (S.session.destroyed) return;
    console.warn('[room] 线路报错', detail);
    if (state.settings.player.autoSwitchLine && S.session.lineIndex + 1 < S.session.lines.length) {
      toast('当前线路播放失败，正在切换线路…');
      setTimeout(() => {
        if (!S.session.destroyed) playLine(S.session.lineIndex + 1);
      }, 300);
      return;
    }
    // 线路用尽：斗鱼 CDN 掐连接、地址过期都在这里兜住，不再让用户点重试。
    if (scheduleReconnect()) {
      S.setHint({ spinner: true, text: '直播流断开，正在重新获取地址…' });
      return;
    }
    S.setHint({
      text: `播放失败：${detail || '无法连接视频流'}`,
      actions: '<button class="btn" id="hint-switch">换线</button><button class="btn primary" id="hint-retry">重试</button>',
    });
    bindHintActions();
  }
  function playHls(url) {
    const Hls = window.Hls;
    const delay = Number(S.session.delaySec) || 0;
    if (Hls && Hls.isSupported()) {
      try {
        const hls = new Hls({
          // 缓冲档位（设置 → 播放缓冲）：窗口大小、起播分片数都在档位表里。
          ...hlsBufferOptions(),
          // 延迟播放：hls.js 直接按秒数决定起播点，不用外面再压一层缓冲。
          ...(delay > 0
            ? { liveSyncDuration: delay + 2, liveMaxLatencyDuration: delay + 12 }
            : {}),
          backBufferLength: 30,
          manifestLoadingTimeOut: 8000,
          fragLoadingTimeOut: 20000,
          // HLS 直连 CDN：平台要求的 Referer / UA 由协议层给，m3u8 与分片都带上。
          xhrSetup: (xhr) => {
            for (const [name, value] of S.session.headers || []) {
              try {
                xhr.setRequestHeader(name, value);
              } catch {
                /* 浏览器禁止设置的请求头保持原样 */
              }
            }
          },
        });
        hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
          S.session.bytesLoaded += Number(data?.frag?.stats?.loaded) || 0;
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data?.fatal) return;
          console.error('hls error', data.type, data.details);
          hls.destroy();
          S.session.player = null;
          S.session.playerProtocol = '';
          onLineError(data.details);
        });
        hls.loadSource(url);
        hls.attachMedia(S.video);
        S.session.player = hls;
        S.session.playerProtocol = 'hls';
        S.session.playerReady = true;
        resumePlayback(true);
        return;
      } catch (error) {
        S.setHint({ text: `创建 HLS 播放器失败：${error}`, actions: '<button class="btn primary" id="hint-retry">重试</button>' });
        bindHintActions();
        return;
      }
    }
    if (S.video.canPlayType('application/vnd.apple.mpegurl')) {
      S.session.playerProtocol = 'native-hls';
      S.session.playerReady = true;
      S.video.src = url;
      resumePlayback();
      return;
    }
    S.setHint({
      text: '当前 WebView 既没有 MSE 也不支持原生 HLS，无法播放这条线路',
      actions: '<button class="btn" id="hint-switch">换线</button>',
    });
    bindHintActions();
  }
  function resumePlayback(skipDelay = false) {
    if (!skipDelay && Number(S.session.delaySec) > 0) {
      S.holdForDelay(Number(S.session.delaySec));
      return;
    }
    playNow();
  }
  function playNow() {
    const promise = S.video.play();
    if (promise?.catch) promise.catch(() => {
      if (S.session.destroyed) return;
      S.video.muted = true;
      S.video.play().catch(() => {});
    });
  }
  function playLine(index) {
    const line = S.session.lines[index];
    if (!line) {
      S.setHint({ text: '没有可用的播放地址', actions: '<button class="btn" id="hint-retry">重试</button>' });
      bindHintActions();
      return;
    }
    S.session.lineIndex = index;
    // 换线路重开一轮尝试，清除「已放弃自动重连」标记。
    S.session.streamDead = false;
    S.setQualityLabel();
    // 换线/重取流时不要 reset() 弹幕层。
    S.setHint({ spinner: true, text: '正在连接视频流…' });
    destroyPlayer();
    if (line.protocol === 'hls') {
      playHls(line.url);
      return;
    }
    if (!window.mpegts || !mpegts.isSupported()) {
      S.setHint({ text: '当前 WebView 不支持 FLV（MSE）播放' });
      return;
    }
    const source = { type: 'flv', url: line.url, isLive: true, cors: true };
    if (S.session.headers?.length) {
      source.headers = Object.fromEntries(S.session.headers);
      source.withCredentials = false;
    }
    let player;
    try {
      player = mpegts.createPlayer(source, {
        // 解封装（FLV → fMP4）放 Worker；创建失败时库内部回退主线程。
        enableWorker: true,
        lazyLoad: false,
        // 缓冲参数见 player-buffer.js；延迟播放时不追帧。
        ...flvBufferOptions(Number(S.session.delaySec) <= 0),
        autoCleanupSourceBuffer: true,
        fixAudioTimestampGap: true,
      });
      player.attachMediaElement(S.video);
      let errored = false;
      player.on(mpegts.Events.ERROR, (_type, detail) => {
        // 一路流出错时会连发多条错误事件，只认第一条并立刻拆掉实例。
        if (errored) return;
        errored = true;
        console.error('mpegts error', _type, detail);
        try {
          player.destroy();
        } catch {
          /* 忽略销毁异常 */
        }
        if (S.session.player === player) {
          S.session.player = null;
          S.session.playerProtocol = '';
          S.session.playerReady = false;
        }
        onLineError(detail);
      });
      player.on(mpegts.Events.LOADING_COMPLETE, () => {
        if (!S.session.destroyed && S.video.paused) S.setHint({ text: '直播流已结束，可以尝试刷新', actions: '<button class="btn primary" id="hint-retry">刷新</button>' });
        bindHintActions();
      });
      player.load();
      S.session.player = player;
      S.session.playerProtocol = 'flv';
      S.session.playerReady = true;
      resumePlayback();
    } catch (error) {
      S.setHint({ text: `创建播放器失败：${error}`, actions: '<button class="btn primary" id="hint-retry">重试</button>' });
      bindHintActions();
    }
  }
  function manualRefreshStream() {
    S.session.stallRetries = 0;
    S.session.streamDead = false;
    refreshStream();
  }
  function bindHintActions() {
    S.hint.querySelector('#hint-retry')?.addEventListener('click', () => manualRefreshStream());
    S.hint.querySelector('#hint-switch')?.addEventListener('click', () => {
      if (S.session.lines.length > 1) playLine((S.session.lineIndex + 1) % S.session.lines.length);
      else toast('当前没有其他线路');
    });
    S.hint.querySelector('#hint-browser')?.addEventListener('click', () => {
      S.openExternal(S.session.detail?.url || roomUrl(S.session.platform, S.session.roomId));
    });
    S.hint.querySelector('#hint-back-home')?.addEventListener('click', () => S.ctx.go('home'));
  }
  function buildLines(payload) {
    const lines = [];
    for (const url of payload.urls || []) lines.push({ url, protocol: 'flv' });
    for (const url of payload.hls_urls || []) lines.push({ url, protocol: 'hls' });
    return lines;
  }
  async function refreshStream() {
    if (!S.session.key) return;
    const request = ++S.streamRequest;
    const keepLine = S.session.lineIndex;
    S.setHint({ spinner: true, text: '正在获取播放地址…' });
    try {
      // 同屏时 A 只要声音：audioOnly 让代理丢掉视频 tag。
      const payload = await api.play(S.session.key, S.session.qualityIndex, {
        audioOnly: S.session.audioOnly,
        forceHttps: state.settings.player.forceHttps,
      });
      if (S.session.destroyed || request !== S.streamRequest) return;
      S.session.lines = buildLines(payload);
      S.session.headers = payload.headers || [];
      // 切档、切音频不该顺手把用户手选的线路重置回第 1 条。
      S.session.lineIndex = Math.min(keepLine, Math.max(0, S.session.lines.length - 1));
      S.session.lineFailures = 0;
      S.setQualityLabel();
      // 斗鱼地址按 expires_in 排续签，其它平台直接返回。
      startStreamRenew(payload.expires_in);
      if (!S.session.lines.length) {
        S.setHint({ text: '这个房间暂时没有可用的播放地址（可能未开播或限制地区）', actions: '<button class="btn" id="hint-retry">重试</button>' });
        bindHintActions();
        return;
      }
      playLine(S.session.lineIndex);
    } catch (error) {
      if (S.session.destroyed || request !== S.streamRequest) return;
      S.setHint({
        text: `获取播放地址失败：${error}`,
        actions: '<button class="btn primary" id="hint-retry">重试</button>',
      });
      bindHintActions();
    }
  }
  function toggleMute(tip = false) {
    S.video.muted = !S.video.muted;
    if (!S.video.muted && S.video.volume === 0) S.video.volume = S.session.lastVolume || 0.8;
    updateVolumeIcon();
    if (tip) S.showHud(`音量 ${Math.round((S.video.muted ? 0 : S.video.volume) * 100)}%`);
  }
  function updateVolumeIcon() {
    const muted = S.video.muted || S.video.volume === 0;
    S.$('ctrl-volume').innerHTML = icon(muted ? 'mute' : 'volume', 21);
    S.volumeRange.value = String(Math.round((muted ? 0 : S.video.volume) * 100));
  }
  function setVolumePop(open) {
    S.volumeWrap.classList.toggle('is-open', Boolean(open));
    S.$('ctrl-volume').classList.toggle('active', Boolean(open));
  }
  function onVolumeOutside(event) {
    if (!S.volumeWrap.classList.contains('is-open')) return;
    if (S.volumeWrap.contains(event.target)) return;
    setVolumePop(false);
  }
  function updatePlayIcon() {
    S.page.classList.toggle('is-paused', S.video.paused);
  }
  function isPlayerFullscreen() {
    return Boolean(document.fullscreenElement) || S.page.classList.contains('is-theater');
  }
  function exitPlayerFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (S.page.classList.contains('is-theater')) setTheater(false);
  }
  function setTheater(active) {
    const setting = state.settings.appearance?.orientation || 'auto';
    const gravityRotation = state.settings.appearance?.gravityRotation !== false;
    const lockedMode = setting === 'portrait' ? 'portrait' : 'landscape';
    const target = active ? (gravityRotation ? 'sensor_landscape' : lockedMode) : setting;
    const apply = () => {
      S.page.classList.toggle('is-theater', active);
      document.documentElement.classList.toggle('is-theater', active);
      S.$('ctrl-fullscreen').innerHTML = icon(active ? 'fullscreenExit' : 'fullscreen', 21);
      // 顶部返回按钮在全屏里表示「退全屏」，标题跟着改，免得点了才发现不是退出直播间。
      const back = S.$('room-back');
      back.title = active ? '退出全屏' : '返回';
      api.setImmersive(active).catch(() => {});
      api.setScreenOrientation(target).catch(() => {});
      S.page.classList.remove('ui-idle');
      S.wake();
      // 进出全屏都会改可用空间（全屏时 stage 由 CSS 拉满，不再用这里的像素高度）。
      requestAnimationFrame(S.relayoutPlayer);
    };
    // 进全屏要跟着转屏：整页先淡出，等方向真的变过去再淡回，盖住系统换窗口的空档。
    // 退全屏时画面本身要缩回原位，再叠一层淡出只是拖时间，直接切。
    // 横竖方向不变时不走这段，免得白闪一下。
    const portraitNow = S.portraitQuery.matches;
    const wantPortrait = !active ? target !== 'landscape' : target === 'portrait';
    rotateTransition(active && wantPortrait !== portraitNow, wantPortrait ? 'portrait' : 'landscape', apply);
  }
  function rotateTransition(willRotate, direction, apply) {
    const html = document.documentElement;
    if (!willRotate || currentMotion() === 'off') {
      apply();
      return;
    }
    const before = S.portraitQuery.matches;
    html.dataset.rotateTo = direction;
    html.classList.add('is-rotating');
    let done = false;
    const reveal = () => {
      if (done) return;
      done = true;
      S.portraitQuery.removeEventListener('change', onFlip);
      html.classList.remove('is-rotating');
      delete html.dataset.rotateTo;
    };
    // 新布局落位后再淡回，一帧之内 WebView 还在按旧尺寸排版。
    const onFlip = () => requestAnimationFrame(() => requestAnimationFrame(reveal));
    setTimeout(() => {
      // 先挂监听再切方向：媒体查询可能在 apply 的同一帧就翻过去。
      S.portraitQuery.addEventListener('change', onFlip);
      apply();
      if (S.portraitQuery.matches !== before) onFlip();
      // 方向到头来没变（个别机型转屏被系统拦下）：别一直暗着。
      setTimeout(reveal, 700);
    }, motionDelay(140));
  }
  function isStageControl(target) {
    return Boolean(target?.closest?.(S.STAGE_NO_DBLCLICK));
  }
  async function toggleFullscreen() {
    if (IS_MOBILE) {
      setTheater(!S.page.classList.contains('is-theater'));
      return;
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        // 只让直播间全屏，避免把左侧导航/顶栏也带进全屏。
        try {
          await S.page.requestFullscreen();
        } catch {
          await document.documentElement.requestFullscreen();
        }
      }
    } catch (error) {
      toast(`全屏失败：${error}`);
    }
    // 进出全屏都先唤出控制条；退出后不要让上一轮的全屏隐藏状态残留。
    S.page.classList.remove('ui-idle');
    S.wake();
  }
  async function togglePip() {
    if (IS_MOBILE) {
      // Android 使用 Activity 级 PiP。
      try {
        const entered = await api.enterPictureInPicture();
        if (entered) {
          setPipMode(true);
          // 小窗里视频要接着放：系统暂停过一次的话这里补一次 play。
          S.video.play().catch(() => {});
          if (S.page.classList.contains('is-dual')) S.videoB.play().catch(() => {});
          toast('已进入小窗，返回键可退出', 'info', 3000);
        } else {
          toast('当前系统不支持小窗播放（需要 Android 8.0 及以上）');
        }
      } catch (error) {
        toast(`小窗播放失败：${error}`);
      }
      return;
    }
    // 只播放音频时没有视频轨，小窗里会是一片黑。
    if (S.page.classList.contains('is-audio-only')) {
      toast('只播放音频时没有画面，小窗里也是黑的');
      return;
    }
    // 小窗显示当前铺满的主画面。
    const pipVideo = S.page.classList.contains('is-dual')
      ? (S.session.dualFlip ? S.video : S.videoB)
      : S.video;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await pipVideo.requestPictureInPicture();
      }
    } catch {
      toast('当前画面不支持画中画');
    }
  }
  function setPipMode(active) {
    document.documentElement.classList.toggle('is-pip', active);
    S.page.classList.toggle('is-pip', active);
    clearInterval(S.session.pipWatch);
    S.session.pipWatch = 0;
    if (!active) return;
    S.session.pipWatch = setInterval(async () => {
      if (S.session.destroyed) {
        clearInterval(S.session.pipWatch);
        S.session.pipWatch = 0;
        return;
      }
      try {
        const stillPip = await api.inPictureInPicture();
        if (!stillPip) setPipMode(false);
      } catch {
        /* 查询失败就保持现状，下一轮再试 */
      }
    }, 1000);
  }
  Object.assign(S, { destroyPlayer, startWatchClock, flushWatch, stopWatchClock, tickWatchClock, pauseUiTimers, resumeUiTimers, scheduleReconnect, startStreamRenew, onLineError, playHls, resumePlayback, playNow, playLine, manualRefreshStream, bindHintActions, buildLines, refreshStream, toggleMute, updateVolumeIcon, setVolumePop, onVolumeOutside, updatePlayIcon, isPlayerFullscreen, exitPlayerFullscreen, setTheater, rotateTransition, isStageControl, toggleFullscreen, togglePip, setPipMode });
}

export function initPlayback(S) {

  // ------------------------------------------------------------ 观看时长统计
  // 只累计真正播放的时间；结算值暂存 watchPending，由心跳写入 localStorage。



  S.session.watchTimer = setInterval(S.tickWatchClock, 30000);


  /// 页面隐藏时停掉纯界面定时器，回到前台按原间隔恢复。


  // 关窗/切页时同步补一次，靠 pagehide 而不是 beforeunload（后者在 WebView2 里不保证触发）。
  S.flushWatchOnHide = () => S.stopWatchClock();
  window.addEventListener('pagehide', S.flushWatchOnHide);
  /// 切到后台：按设置决定停不停播、收不收弹幕；回到前台按原状态恢复。
  S.onVisibilityChange = () => {
    if (document.hidden) {
      S.stopWatchClock();
      S.pauseUiTimers();
      if (!state.settings.live.allowBackground && !S.video.paused) {
        S.session.pausedByHidden = true;
        S.video.pause();
      }
      if (state.settings.live.hideDanmakuOnMinimize && S.session.danmakuEnabled) {
        S.session.danmakuHidden = true;
        S.danmaku?.setEnabled(false);
      }
      return;
    }
    S.resumeUiTimers();
    if (S.session.pausedByHidden) {
      S.session.pausedByHidden = false;
      S.video.play().catch(() => {});
    }
    if (S.session.danmakuHidden) {
      S.session.danmakuHidden = false;
      S.danmaku?.setEnabled(S.session.danmakuEnabled);
    }
    if (!S.video.paused) S.startWatchClock();
  };
  document.addEventListener('visibilitychange', S.onVisibilityChange);

  // 线路播放失败：先自动重连/换线，放弃后显示错误页（FLV 与 HLS 共用）。
  /// 自动重连一轮，返回 false 表示已放弃。连发的 ERROR 由 `reconnecting` 去重。
  /// 退避 700ms × 次数，第三轮失败后交给用户。

  /// 斗鱼直链在 `expire` 到期前重新签名续期。
  /// 只更新代理里同一 token 的地址，播放器与 HTTP 流不中断。
  S.STREAM_RENEW_FALLBACK_S = 40 * 60;
  /// 提前量：一次请求 + 握手的时间，外加 CDN 时钟误差余量。
  S.STREAM_RENEW_LEAD_S = 45;



  // HLS 线路：优先 hls.js（MSE），没有 MSE 时退回原生 HLS（iOS/WKWebView 那条路）。

  // 自动播放被拦截时静音兜底。
  /// skipDelay 供 hls.js 使用，避免重复等待起播。



  /// 用户主动刷新：先清除「已放弃重连」标记再重取流。


  // FLV 走本机代理，HLS 直连，按此顺序作为线路。

  // 取流请求序号：连点清晰度、卡顿重取与手动刷新会并发，只认最后一次的结果。
  S.streamRequest = 0;


  /// 静音开关；带 tip 时给出与滚轮一致的音量提示。


  /// 手机上的音量浮层开关（桌面不用，靠 :hover）。

  /// 点浮层外收起音量条；按钮本身不算外。


  /// 是否处于铺满画面状态：桌面看 Fullscreen API，安卓看 html.is-theater。

  /// 退出铺满状态（不离开直播间）。

  /// 安卓全屏：html.is-theater 铺满画面，set_immersive 隐藏系统栏，方向由重力感应开关决定。

  /// 方向切换的过渡：淡出 → 换向 → 等 media query 真的翻过去 → 淡入。

  /// 双击切全屏要跳过的区域：控制条、顶栏、错误卡、SC 卡与小窗。
  S.STAGE_NO_DBLCLICK = [
    '.player-controls',
    '.room-topbar',
    '.stage-hint',
    '.sc-float-card',
    '.pip-close',
    '.audio-only-badge',
    '.is-pip',
    'button',
    'input',
    'textarea',
    'select',
    'a',
  ].join(', ');




  /// PiP 模式：只保留视频铺满，并每秒轮询系统状态以便退出时还原布局。

  S.video.addEventListener('playing', () => {
    S.setHint(null);
    S.updatePlayIcon();
    // 重新出画后重排空闲定时器。
    S.wake();
    S.session.failed = false;
    // 出画即本轮重连成功，计数清零。
    S.session.errorRetries = 0;
    S.session.reconnecting = false;
    S.session.playStartedAt = Date.now();
    S.session.lastProgressTime = S.video.currentTime;
    S.session.lastProgressAt = Date.now();
    // 首帧后按真实比例调整舞台高度。
    S.relayoutPlayer();
    // 真正出画了才开始计观看时长。
    S.startWatchClock();
  });
  S.video.addEventListener('ended', () => {
    if (S.session.destroyed) return;
    // 流断了就不该继续累计时长，重连上会由 playing 重新开始计时。
    S.stopWatchClock();
    // 失效分片自动重取一次。
    if (S.scheduleReconnect()) {
      S.setHint({ spinner: true, text: '直播流意外结束，正在重新连接…' });
      return;
    }
    S.setHint({
      text: '直播流已结束，可以刷新看看，或者换一条线路。',
      actions: '<button class="btn primary" id="hint-retry">刷新</button>',
    });
    S.bindHintActions();
  });
  S.video.addEventListener('pause', () => {
    S.updatePlayIcon();
    S.page.classList.remove('ui-idle');
    S.stopWatchClock();
  });
  S.video.addEventListener('volumechange', S.updateVolumeIcon);
  S.video.addEventListener('error', () => {
    if (S.session.destroyed) return;
    S.stopWatchClock();
    S.setHint({ text: '视频播放出错，请尝试刷新或换线', actions: '<button class="btn" id="hint-retry">刷新</button>' });
    S.bindHintActions();
  });
  // 直播不提供暂停：单击唤出控制条，双击切全屏。双击挂在舞台上以覆盖所有画面元素。
  S.video.addEventListener('click', S.wake);
  // 拦截双击默认动作以免选中 video；对控件不生效。
  S.stage.addEventListener('mousedown', (event) => {
    if (event.detail > 1 && !S.isStageControl(event.target)) event.preventDefault();
  });
  S.stage.addEventListener('dblclick', (event) => {
    if (S.isStageControl(event.target)) return;
    S.toggleFullscreen();
  });

  // ------------------------------------------------------------ 房间信息

  // 观众数据口径：B 站为累计观看，抖音/快手为实时在看。
  S.AUDIENCE_LABEL = { douyin: '在看', kuaishou: '在看' };
  // 守卫人数在各站的叫法。
  S.GUARD_LABEL = { bilibili: '大航海', huya: '守护', douyu: '贵宾' };
  // 斗鱼的贵宾是贵族人数，用人群图标；B 站 / 虎牙是付费守护，用船锚。
  S.GUARD_ICON = { douyu: 'users' };

  /// 观众数据格的文案与数值；无数据返回 null。
}
