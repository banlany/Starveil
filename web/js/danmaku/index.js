// 弹幕层入口：主线程只负责画布、尺寸、指针与表情加载，调度与绘制在 Worker 里。
// 消息协议：
//   → init / config / resize / send / hover / hover-leave / fonts-ready / enabled / clear
//     / tick / run / halt / stats / destroy
//   ← ready / backend / stats / image-needed / idle / error
// 不支持 OffscreenCanvas 时退回主线程渲染，行为一致。

import { FALLBACK_CONFIG, QUEUE_WAIT_DEFAULT } from './config.js';
import { createEngine } from './engine.js';
import { createScheduler } from './scheduler.js';
import { createTextCache } from './tex.js';
import { createBackend2D } from './backend-2d.js';
import { createBackendDom } from './backend-dom.js';
import { createFrameClock } from './clock.js';

/// 界面字体取自 body 计算后的 font-family。
function themeFontFamily() {
  try {
    const value = getComputedStyle(document.body).fontFamily;
    if (value && value.trim()) return value;
  } catch {
    /* 取不到就用兜底 */
  }
  return '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif';
}

/**
 * 创建一个弹幕层。
 * @param {HTMLElement} container 弹幕容器（.danmaku-layer）
 * @param {HTMLVideoElement} video 播放器元素，用于读取丢帧统计
 * @param {object} config 初始弹幕设置，避免建好再重建一次
 */
export function createDanmakuLayer(container, video, config = null) {
  const host = document.createElement('div');
  host.className = 'danmaku-canvas-host';
  const canvas = document.createElement('canvas');
  canvas.className = 'danmaku-canvas';
  host.appendChild(canvas);
  container.appendChild(host);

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
  /// 间隔抖动率 = 最大偏差 / 平均间隔 × 100，用于呈现节拍参考。
  function intervalsJitter(values) {
    if (values.length < 10) return null;
    let sum = 0;
    for (const d of values) sum += d;
    const mean = sum / values.length;
    if (mean <= 0) return 0;
    let maxDev = 0;
    for (const d of values) {
      const dev = Math.abs(d - mean);
      if (dev > maxDev) maxDev = dev;
    }
    return Math.round((maxDev / mean) * 1000) / 10;
  }
  /// 主线程响应延迟的 95 分位，比平均值更能暴露偶发阻塞。
  function percentile95(values) {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return Math.round(sorted[Math.floor(0.95 * (sorted.length - 1))]);
  }
  let stats = { sent: 0, active: 0, queued: 0, dropped: 0, cached: 0, backend: '' };

  // 表情只加载一次，位图交给渲染线程。
  const images = new Map();
  function ensureImage(url) {
    const known = images.get(url);
    if (known) return;
    images.set(url, { ready: false });
    if (images.size > 300) {
      // 只淘汰加载完成的旧图。删掉仍在加载的项会让 onload 静默丢弃位图，
      // 渲染线程那边的占位永远不就绪，弹幕卡在 pending 直到超时。
      for (const [oldUrl, entry] of images) {
        if (images.size <= 300) break;
        if (oldUrl === url || !entry.ready) continue;
        images.delete(oldUrl);
      }
    }
    const image = new Image();
    // 必须走 CORS：未获 CORS 批准的 ImageBitmap 是「被跨域污染」的，postMessage 转移时
    // 直接抛 DataCloneError，渲染线程永远收不到图，表情弹幕只剩一段空白。
    // 表情图都在自家 CDN 上，允许跨域；个别不支持时会走 onerror，按无表情处理。
    image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    image.onload = () => {
      createImageBitmap(image)
        .then((bitmap) => {
          const entry = images.get(url);
          if (!entry) {
            bitmap.close();
            return;
          }
          if (worker) worker.postMessage({ type: 'image', url, bitmap }, [bitmap]);
          else engine?.setImage(url, bitmap);
          entry.ready = true;
          wake();
        })
        .catch(() => {
          if (worker) worker.postMessage({ type: 'image-failed', url });
          else engine?.failImage(url);
          wake();
        });
    };
    image.onerror = () => {
      if (worker) worker.postMessage({ type: 'image-failed', url });
      else engine?.failImage(url);
      wake();
    };
    image.src = url;
  }

  // ------------------------------------------------------------ 渲染线程

  let worker = null;
  let engine = null;

  let surface = canvas;
  // 画布交给渲染线程后不能再取上下文，切回时必须换一块新的。
  let transferred = false;
  let domBackend = null;
  // 当前实际渲染路径（dom / canvas）；DOM 建不起来一次后本实例不再重试。
  let path = '';
  let domFailed = false;
  let workerReady = false;
  let fallbackTimer = 0;
  let fontObserver = null;

  function startInline(target = surface) {
    const dpr = window.devicePixelRatio || 1;
    const backend = createBackend2D(target);
    engine = createEngine({
      backend,
      tex: createTextCache({ dpr, perf: settings.perf }),
      scheduler: createScheduler({ maxWait: Number(settings.queueWait) || QUEUE_WAIT_DEFAULT }),
      config: settings,
      bodyFont,
      onImageNeeded: (url) => ensureImage(url),
    });
    engine.setEnabled(enabled);
    engine.resize(host.clientWidth || 1, host.clientHeight || 1, dpr);
    path = 'canvas';
  }

  /// DOM 后端：文本与表情由浏览器排版，弹幕层没有画布，动画交给合成器。
  function startDom() {
    surface.style.display = 'none';
    domBackend = createBackendDom(host);
    engine = createEngine({
      backend: domBackend,
      // 位图缓存只为 measure 服务，DOM 后端不生成位图。
      tex: createTextCache({ dpr: 1, perf: settings.perf }),
      scheduler: createScheduler({ maxWait: Number(settings.queueWait) || QUEUE_WAIT_DEFAULT }),
      config: settings,
      bodyFont,
      // 表情交给 <img> 自己加载，不走位图通路。
      onImageNeeded: null,
    });
    engine.setEnabled(enabled);
    engine.resize(host.clientWidth || 1, host.clientHeight || 1, 1);
    stats.backend = 'dom';
    path = 'dom';
  }

  /// 拆掉当前渲染路径：渲染线程、主线程引擎与 DOM 舞台一并释放。
  function disposeAll() {
    if (worker) {
      worker.terminate();
      worker = null;
    }
    workerReady = false;
    clearTimeout(fallbackTimer);
    fallbackTimer = 0;
    engine?.destroy();
    engine = null;
    domBackend = null;
    path = '';
    images.clear();
    surface.style.display = '';
  }

  /// 按当前 renderer 设置启动渲染路径。
  /// auto 与 dom 都先试 DOM 合成；起不来再往下走 WebGPU / Canvas 2D。
  function startRender() {
    if (settings.renderer === 'auto' || settings.renderer === 'dom') {
      if (tryStartDom()) return;
    }
    if (transferred) replaceCanvas();
    surface.style.display = '';
    if (canOffscreen) {
      try {
        launchWorker(surface);
      } catch (error) {
        useInline(error);
      }
    } else {
      startInline();
    }
  }

  /// DOM 后端建不起来时拆掉已插入的舞台，避免画布路径下多一层空节点。
  function tryStartDom() {
    try {
      startDom();
      return true;
    } catch (error) {
      console.error('[danmaku] dom unavailable', error);
      domFailed = true;
      domBackend?.destroy?.();
      domBackend = null;
      surface.style.display = '';
      return false;
    }
  }

  /// 画布交给 Worker 后不能再取 2D 上下文，回退时换一块新的。
  function replaceCanvas() {
    const next = document.createElement('canvas');
    next.className = 'danmaku-canvas';
    surface.replaceWith(next);
    surface = next;
    transferred = false;
    return next;
  }

  /// 回退主线程渲染。画布转移后取不到 2D 上下文，换一块新的。
  function useInline(reason) {
    if (destroyed) return;
    worker?.terminate();
    worker = null;
    workerReady = false;
    clearTimeout(fallbackTimer);
    fallbackTimer = 0;
    // 表情位图已转移给旧线程，重新加载才能交给新的渲染引擎。
    images.clear();
    startInline(replaceCanvas());
    wake();
    if (reason) console.error('[danmaku] worker unavailable', reason);
  }

  function launchWorker(target) {
    const instance = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker = instance;
    path = 'canvas';
    const offscreen = target.transferControlToOffscreen();
    transferred = true;
    worker.onmessage = (event) => {
      if (worker !== instance) return;
      const message = event.data;
      if (message.type === 'ready') {
        workerReady = true;
        clearTimeout(fallbackTimer);
        fallbackTimer = 0;
        syncLoop();
      } else if (message.type === 'idle') {
        idle = true;
        syncLoop();
      } else if (message.type === 'stats') stats = { ...stats, ...message.data };
      else if (message.type === 'image-needed') ensureImage(message.data.url);
      else if (message.type === 'backend') stats.backend = message.data.name;
      else if (message.type === 'error') console.error('[danmaku]', message.data.message, message.data.stack);
    };
    worker.onerror = (event) => {
      if (worker === instance) useInline(event?.message || '');
    };
    worker.postMessage({
      type: 'init',
      canvas: offscreen,
      config: settings,
      bodyFont,
      width: Math.max(1, host.clientWidth),
      height: Math.max(1, host.clientHeight),
      dpr: window.devicePixelRatio || 1,
    }, [offscreen]);
    workerReady = false;
    clearTimeout(fallbackTimer);
    // 后端初始化卡住或 worker 脚本起不来时，主线程接管。
    fallbackTimer = setTimeout(() => {
      if (!workerReady) useInline('就绪超时');
    }, 3000);
  }

  /// 切换渲染后端：WebGPU 与 2D 上下文互斥，必须换画布重建渲染线程。
  function restartWorker() {
    if (!worker) return;
    worker.terminate();
    worker = null;
    workerReady = false;
    clearTimeout(fallbackTimer);
    images.clear();
    try {
      launchWorker(replaceCanvas());
    } catch (error) {
      useInline(error);
    }
  }

  const canOffscreen = typeof canvas.transferControlToOffscreen === 'function' && typeof Worker === 'function';
  startRender();

  // 界面字体写在根元素的行内样式上，变化时重算弹幕字体栈。
  if (typeof MutationObserver === 'function') {
    fontObserver = new MutationObserver(() => {
      if (themeFontFamily() === bodyFont) return;
      applyConfig(settings);
    });
    fontObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  }

  // ------------------------------------------------------------ 帧驱动

  function frameWanted() {
    return !destroyed && enabled && !document.hidden && !(worker && !workerReady) && !idle;
  }

  function syncLoop() {
    if (frameWanted()) {
      if (running) return;
      running = true;
      rafStride = 0;
      clock.reset();
      if (worker) worker.postMessage({ type: 'run' });
      raf = requestAnimationFrame(loop);
    } else if (running) {
      running = false;
      cancelAnimationFrame(raf);
      raf = 0;
      // 停帧期间渲染线程不许自驱补帧。
      if (worker) worker.postMessage({ type: 'halt' });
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
      if (worker) worker.postMessage({ type: 'halt' });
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
      if (worker) worker.postMessage({ type: 'stats' });
      else if (engine) stats = { ...stats, ...engine.stats(), ...clock.stats() };
    }
    if (worker) {
      // Worker 自己取时钟，主线程只给 vsync 节拍。
      worker.postMessage({ type: 'tick' });
      return;
    }
    const frame = clock.step(wallNow);
    idle = engine?.tick(frame.now, frame.dt) ?? true;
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
    if (worker) worker.postMessage({ type: 'resize', width, height, dpr });
    else engine?.resize(width, height, dpr);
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
    if (worker) worker.postMessage({ type: 'hover', x, y });
    else engine?.setHover(x, y);
  }
  function onMove(event) {
    hoverPoint = { x: event.clientX, y: event.clientY };
    if (hoveredQueued) return;
    hoveredQueued = true;
    requestAnimationFrame(flushHover);
  }
  function onLeave() {
    hoverPoint = null;
    if (worker) worker.postMessage({ type: 'hover-leave' });
    else engine?.clearHover();
  }
  hoverTarget.addEventListener('mousemove', onMove, { passive: true });
  hoverTarget.addEventListener('mouseleave', onLeave, { passive: true });

  // 字体就绪后位图要按最终字形重新光栅化。
  document.fonts?.ready.then(() => {
    if (destroyed) return;
    if (worker) worker.postMessage({ type: 'fonts-ready' });
    else engine?.fontsReady();
    wake();
  }).catch(() => {});

  // ------------------------------------------------------------ 对外接口

  function applyConfig(next) {
    const previousRenderer = settings.renderer;
    settings = { ...FALLBACK_CONFIG, ...(next || {}) };
    bodyFont = themeFontFamily();
    // 目标路径按「auto 也优先 DOM」解析；DOM 建不起来时固定走画布。
    const wantsDom = (settings.renderer === 'dom' || settings.renderer === 'auto') && !domFailed;
    if (path !== (wantsDom ? 'dom' : 'canvas')) {
      // DOM 后端在主线程，与离屏画布的渲染线程互斥，只能整层重建。
      disposeAll();
      startRender();
      wake();
      return;
    }
    if (worker && settings.renderer !== previousRenderer) {
      restartWorker();
      return;
    }
    const payload = { ...settings, bodyFont };
    if (worker) worker.postMessage({ type: 'config', config: payload });
    else engine?.update(payload);
    wake();
  }

  const api = {
    /** 应用新的弹幕设置；已上屏的弹幕保持原有快照。 */
    update(next) {
      applyConfig(next);
    },
    /** 交给调度；表情图未就绪的条目等图加载后上屏。 */
    send(message) {
      if (destroyed || !enabled) return;
      if (worker) worker.postMessage({ type: 'send', message });
      else engine?.send(message);
      wake();
    },
    /** 开关弹幕 */
    setEnabled(value) {
      enabled = Boolean(value);
      if (worker) worker.postMessage({ type: 'enabled', value: enabled });
      else engine?.setEnabled(enabled);
      if (enabled) wake();
      else syncLoop();
    },
    /** 清空屏上与队列 */
    clear() {
      if (worker) worker.postMessage({ type: 'clear' });
      else engine?.clear();
      wake();
    },
    reset() {
      api.clear();
    },
    /** 调试用：取渲染线程的统计。 */
    requestStats() {
      if (worker) worker.postMessage({ type: 'stats' });
      return stats;
    },
    /** 性能面板：主线程帧率、画布尺寸、视频丢帧与渲染线程统计。 */
    sampleStats() {
      const quality = video?.getVideoPlaybackQuality?.() || {};
      // 停帧超过 1.2 秒视为没有在渲染：弹幕关闭、屏上无弹幕或页面隐藏。
      const idleNow = performance.now() - lastFrameWall > 1200;
      return {
        backend: stats.backend || '',
        // 停帧后 worker 不再回传统计，active 会停在最后一次的值；
        // 此时必须跟随 idleNow 归零，否则面板拿旧值当「有弹幕」再拿归零的帧率判成卡顿。
        active: idleNow ? 0 : stats.active,
        queued: stats.queued,
        sent: stats.sent || 0,
        dropped: stats.dropped,
        cached: stats.cached,
        tick: stats.tick ?? 0,
        gpuMs: stats.gpuMs ?? null,
        drawFps: idleNow ? 0 : stats.drawFps || 0,
        // 屏幕刷新率与出帧率对照：高刷屏上 drawFps 掉一半时 captureRatio 约为 0.5。
        rafFps: idleNow ? 0 : rafFps,
        // 出帧节拍由渲染线程测，经 engine.stats 透传。
        submitJitter: idleNow ? null : stats.submitJitter ?? null,
        submitSpikes: idleNow ? null : stats.submitSpikes ?? null,
        presentJitter: idleNow ? null : presentJitter,
        mainLagP95: idleNow ? null : mainLagP95,
        fpsLimit: Number(settings.fps) || 0,
        dropRate: idleNow ? 0 : stats.dropRate || 0,
        latency: stats.latency || { p50: 0, p95: 0, max: 0 },
        congestionWindowMs: stats.congestionWindowMs || 5000,
        clamp: idleNow ? 0 : stats.clamp || 0,
        droppedMs: idleNow ? 0 : stats.droppedMs || 0,
        canvasWidth: stats.canvasWidth || 0,
        canvasHeight: stats.canvasHeight || 0,
        dpr: stats.dpr || window.devicePixelRatio || 1,
        texDpr: stats.texDpr || 1,
        canvasScale: stats.canvasScale || 1,
        videoWidth: video?.videoWidth || 0,
        videoHeight: video?.videoHeight || 0,
        videoDropped: Number(quality.droppedVideoFrames) || 0,
        videoFrames: Number(quality.totalVideoFrames) || 0,
      };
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
      clearTimeout(fallbackTimer);
      if (resizeHandle) cancelAnimationFrame(resizeHandle);
      fontObserver?.disconnect();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      hoverTarget.removeEventListener('mousemove', onMove);
      hoverTarget.removeEventListener('mouseleave', onLeave);
      if (worker) {
        worker.postMessage({ type: 'destroy' });
        worker.terminate();
        worker = null;
      }
      engine?.destroy();
      engine = null;
      images.clear();
      host.remove();
    },
  };

  host.__danmaku = {
    get engine() {
      return engine;
    },
    get worker() {
      return worker;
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
      return engine?.items || [];
    },
    get fixed() {
      return engine?.fixed || [];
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
