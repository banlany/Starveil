// 弹幕层入口：主线程只负责画布、尺寸、指针与表情加载，调度与绘制在 Worker 里。
// 消息协议：
//   → init / config / resize / send / hover / hover-leave / fonts-ready / enabled / clear
//     / tick / run / halt / stats / destroy
//   ← ready / backend / stats / image-needed / idle / error
// 不支持 OffscreenCanvas 时退回主线程渲染，行为一致。

import { FALLBACK_CONFIG } from './config.js';
import { createFrameClock } from './clock.js';
import { themeFontFamily } from './font.js';
import { createImageStore } from './images.js';
import { intervalsJitter, percentile95, sampleSnapshot } from './metrics.js';
import { createRuntime } from './runtime.js';

/**
 * 创建一个弹幕层。
 * @param {HTMLElement} container 弹幕容器（.danmaku-layer）
 * @param {HTMLVideoElement} video 播放器元素，用于读取丢帧统计
 * @param {object} config 初始弹幕设置，避免建好再重建一次
 */
export function createDanmakuLayer(container, video, config = null) {
  let settings = { ...FALLBACK_CONFIG, ...(config || {}) };
  let bodyFont = themeFontFamily();
  let enabled = true;
  let destroyed = false;
  let raf = 0;
  let lastStats = 0;
  // 限帧按 vsync 整数倍抽帧：165Hz 上 60 帧目标取每 3 帧一次，节拍恒定 18.18ms。
  let rafStride = 0;
  let running = false;
  let idle = false;
  // 最近一帧的墙钟时刻：用于判断弹幕层是否已经停帧（idle）。
  let lastFrameWall = 0;
  // 帧时钟：主线程回退渲染时用它推进；Worker 里有独立的一份。
  // 单帧推进量受限，视频解码链路阻塞时弹幕不会在恢复那一帧集体猛跳。
  const clock = createFrameClock();
  // 主线程 rAF 节奏：屏幕刷新率与帧间隔抖动。出帧率与它对照才能看出高刷屏掉帧。
  // 用真实 rAF 间隔，不受 fps 抽帧与平滑时钟影响。
  let rafCount = 0;
  let rafFps = 0;
  let rafStatsStart = 0;
  // 呈现节拍：rAF 原始时间戳的间隔（vsync 节拍），作环境参考。
  let lastRafNow = 0;
  const presentGaps = [];
  let presentJitter = null;
  // 主线程响应：回调真正开始执行的时刻相对 rAF 时间戳的滞后，p95 反映主线程被谁拖住。
  const mainLags = [];
  let mainLagP95 = null;
  let stats = { sent: 0, active: 0, queued: 0, dropped: 0, cached: 0, backend: '' };

  // 表情只加载一次，位图交给渲染线程。
  const imageStore = createImageStore({
    setImage: (url, bitmap) => runtime.setImage(url, bitmap),
    failImage: (url) => runtime.failImage(url),
    wake: () => wake(),
  });

  const runtime = createRuntime({
    container,
    getSettings: () => settings,
    getBodyFont: () => bodyFont,
    isEnabled: () => enabled,
    isDestroyed: () => destroyed,
    imageStore,
    ensureImage: (url) => imageStore.ensure(url),
    onStats: (data) => {
      stats = { ...stats, ...data };
    },
    onWake: () => wake(),
    onLoopChange: (kind) => {
      if (kind === 'idle') idle = true;
      syncLoop();
    },
    onFallback: (reason) => console.error('[danmaku] worker unavailable', reason),
  });
  const host = runtime.host;

  // 界面字体写在根元素的行内样式上，变化时重算弹幕字体栈。
  let fontObserver = null;
  if (typeof MutationObserver === 'function') {
    fontObserver = new MutationObserver(() => {
      if (themeFontFamily() === bodyFont) return;
      applyConfig(settings);
    });
    fontObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  }

  // ------------------------------------------------------------ 帧驱动

  function frameWanted() {
    return !destroyed && enabled && !document.hidden && !(runtime.worker && !runtime.ready) && !idle;
  }

  function syncLoop() {
    if (frameWanted()) {
      if (running) return;
      running = true;
      rafStride = 0;
      clock.reset();
      if (runtime.worker) runtime.worker.postMessage({ type: 'run' });
      raf = requestAnimationFrame(loop);
    } else if (running) {
      running = false;
      cancelAnimationFrame(raf);
      raf = 0;
      // 停帧期间渲染线程不许自驱补帧。
      if (runtime.worker) runtime.worker.postMessage({ type: 'halt' });
    }
  }

  /// 有新内容或状态变化：重新起帧，恢复后引擎时钟保持连续。
  function wake() {
    idle = false;
    syncLoop();
  }

  function loop(now) {
    if (!frameWanted()) {
      running = false;
      if (runtime.worker) runtime.worker.postMessage({ type: 'halt' });
      return;
    }
    raf = requestAnimationFrame(loop);
    const wallNow = performance.now();
    lastFrameWall = wallNow;
    // 呈现节拍与主线程响应：用 rAF 原始时间戳，不受帧时钟影响。
    if (lastRafNow > 0) {
      const rawGap = now - lastRafNow;
      if (rawGap > 0 && rawGap < 500) {
        presentGaps.push(rawGap);
        if (presentGaps.length > 60) presentGaps.shift();
      }
    }
    lastRafNow = now;
    // rAF 时间戳是 vsync 时刻，wallNow 是回调真正开始执行的时刻；差值即主线程滞后。
    const lag = wallNow - now;
    if (lag >= 0 && lag < 500) {
      mainLags.push(lag);
      if (mainLags.length > 60) mainLags.shift();
    }
    // rAF 节奏：统计真实刷新率，每秒结算一次。
    rafCount += 1;
    if (!rafStatsStart) rafStatsStart = wallNow;
    if (wallNow - rafStatsStart >= 1000) {
      rafFps = Math.round((rafCount * 1000) / (wallNow - rafStatsStart));
      presentJitter = intervalsJitter(presentGaps);
      mainLagP95 = percentile95(mainLags);
      rafCount = 0;
      rafStatsStart = wallNow;
    }
    const fps = Number(settings.fps) || 0;
    if (fps >= 10 && rafFps > 0) {
      const stride = Math.max(1, Math.round(rafFps / fps));
      if (stride > 1) {
        rafStride += 1;
        if (rafStride < stride) return;
      }
      rafStride = 0;
    }
    if (wallNow - lastStats > 1000) {
      lastStats = wallNow;
      if (runtime.worker) runtime.worker.postMessage({ type: 'stats' });
      else if (runtime.engine) stats = { ...stats, ...runtime.engine.stats(), ...clock.stats() };
    }
    if (runtime.worker) {
      // Worker 自己取时钟，主线程只给 vsync 节拍。
      runtime.worker.postMessage({ type: 'tick' });
      return;
    }
    const frame = clock.step(wallNow);
    idle = runtime.engine?.tick(frame.now, frame.dt) ?? true;
    if (idle) {
      running = false;
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }
  syncLoop();

  const onVisibility = () => {
    if (document.hidden) syncLoop();
    else wake();
  };
  document.addEventListener('visibilitychange', onVisibility);

  // ------------------------------------------------------------ 尺寸

  function resize() {
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    const dpr = window.devicePixelRatio || 1;
    if (runtime.worker) runtime.worker.postMessage({ type: 'resize', width, height, dpr });
    else runtime.engine?.resize(width, height, dpr);
    wake();
  }

  let resizeHandle = 0;
  const observer = new ResizeObserver(() => {
    if (resizeHandle) return;
    resizeHandle = requestAnimationFrame(() => {
      resizeHandle = 0;
      resize();
    });
  });
  observer.observe(host);

  // ------------------------------------------------------------ 悬停暂停

  let hoveredQueued = false;
  let hoverPoint = null;

  const hoverTarget = container.parentElement || container;
  function flushHover() {
    hoveredQueued = false;
    if (destroyed || !hoverPoint) return;
    const rect = host.getBoundingClientRect();
    const x = hoverPoint.x - rect.left;
    const y = hoverPoint.y - rect.top;
    if (runtime.worker) runtime.worker.postMessage({ type: 'hover', x, y });
    else runtime.engine?.setHover(x, y);
  }
  function onMove(event) {
    // 触屏点按也会派发 mousemove，之后不会有 mouseleave，弹幕会一直冻在屏上。
    if (event.sourceCapabilities?.firesTouchEvents) return;
    hoverPoint = { x: event.clientX, y: event.clientY };
    if (hoveredQueued) return;
    hoveredQueued = true;
    requestAnimationFrame(flushHover);
  }
  function onLeave() {
    hoverPoint = null;
    if (runtime.worker) runtime.worker.postMessage({ type: 'hover-leave' });
    else runtime.engine?.clearHover();
  }
  hoverTarget.addEventListener('mousemove', onMove, { passive: true });
  hoverTarget.addEventListener('mouseleave', onLeave, { passive: true });

  // 字体就绪后位图要按最终字形重新光栅化。
  document.fonts?.ready.then(() => {
    if (destroyed) return;
    if (runtime.worker) runtime.worker.postMessage({ type: 'fonts-ready' });
    else runtime.engine?.fontsReady();
    wake();
  }).catch(() => {});

  // ------------------------------------------------------------ 对外接口

  function applyConfig(next) {
    settings = { ...FALLBACK_CONFIG, ...(next || {}) };
    bodyFont = themeFontFamily();
    runtime.apply();
  }

  const api = {
    /** 应用新的弹幕设置；已上屏的弹幕保持原有快照。 */
    update(next) {
      applyConfig(next);
    },
    /** 交给调度；表情图未就绪的条目等图加载后上屏。 */
    send(message) {
      if (destroyed || !enabled) return;
      if (runtime.worker) runtime.worker.postMessage({ type: 'send', message });
      else runtime.engine?.send(message);
      wake();
    },
    /** 开关弹幕 */
    setEnabled(value) {
      enabled = Boolean(value);
      if (runtime.worker) runtime.worker.postMessage({ type: 'enabled', value: enabled });
      else runtime.engine?.setEnabled(enabled);
      if (enabled) wake();
      else syncLoop();
    },
    /** 清空屏上与队列 */
    clear() {
      if (runtime.worker) runtime.worker.postMessage({ type: 'clear' });
      else runtime.engine?.clear();
      wake();
    },
    reset() {
      api.clear();
    },
    /** 调试用：取渲染线程的统计。 */
    requestStats() {
      if (runtime.worker) runtime.worker.postMessage({ type: 'stats' });
      return stats;
    },
    /** 性能面板：主线程帧率、画布尺寸、视频丢帧与渲染线程统计。 */
    sampleStats() {
      return sampleSnapshot({
        stats,
        video,
        lastFrameWall,
        rafFps,
        presentJitter,
        mainLagP95,
        fpsLimit: Number(settings.fps) || 0,
        now: performance.now(),
      });
    },
    get sent() {
      return stats.sent;
    },
    get active() {
      return stats.active;
    },
    get queued() {
      return stats.queued;
    },
    get dropped() {
      return stats.dropped;
    },
    get cached() {
      return stats.cached;
    },
    get backend() {
      return stats.backend;
    },
    get config() {
      return settings;
    },
    destroy() {
      destroyed = true;
      running = false;
      cancelAnimationFrame(raf);
      if (resizeHandle) cancelAnimationFrame(resizeHandle);
      fontObserver?.disconnect();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      hoverTarget.removeEventListener('mousemove', onMove);
      hoverTarget.removeEventListener('mouseleave', onLeave);
      runtime.dispose();
      imageStore.clear();
    },
  };

  host.__danmaku = {
    get engine() {
      return runtime.engine;
    },
    get worker() {
      return runtime.worker;
    },
    get sent() {
      return stats.sent;
    },
    get active() {
      return stats.active;
    },
    get queued() {
      return stats.queued;
    },
    get dropped() {
      return stats.dropped;
    },
    get cached() {
      return stats.cached;
    },
    get config() {
      return settings;
    },
    get backend() {
      return stats.backend;
    },
    get items() {
      return runtime.engine?.items || [];
    },
    get fixed() {
      return runtime.engine?.fixed || [];
    },
    send(message) {
      api.send(message);
    },
    update(config) {
      applyConfig(config);
    },
    clear() {
      api.clear();
    },
    stats() {
      return api.requestStats();
    },
    sampleStats() {
      return api.sampleStats();
    },
  };

  return api;
}
