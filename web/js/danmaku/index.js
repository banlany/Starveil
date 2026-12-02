// 弹幕层入口：主线程只负责画布、尺寸、指针与表情加载，调度与绘制在 Worker 里。
// 消息协议：
//   → init / config / resize / send / hover / hover-leave / fonts-ready / enabled / clear / tick / destroy
//   ← ready / backend / stats / image-needed
// 不支持 OffscreenCanvas 时退回主线程渲染，行为一致。

import { FALLBACK_CONFIG } from './config.js';
import { createEngine } from './engine.js';
import { createScheduler } from './scheduler.js';
import { createTextCache } from './tex.js';
import { createBackend2D } from './backend-2d.js';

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
 * @param {HTMLVideoElement} _video 播放器元素，保留参数以兼容调用方
 * @param {object} config 初始弹幕设置，避免建好再重建一次
 */
export function createDanmakuLayer(container, _video, config = null) {
  const host = document.createElement('div');
  host.className = 'danmaku-canvas-host';
  const canvas = document.createElement('canvas');
  canvas.className = 'danmaku-canvas';
  host.appendChild(canvas);
  container.appendChild(host);

  let settings = { ...FALLBACK_CONFIG, ...(config || {}) };
  const bodyFont = themeFontFamily();
  let enabled = true;
  let destroyed = false;
  let raf = 0;
  let lastPaint = 0;
  let lastStats = 0;
  let stats = { sent: 0, active: 0, queued: 0, dropped: 0, cached: 0, backend: '' };

  // 表情只加载一次，位图交给渲染线程。
  const images = new Map();
  function ensureImage(url) {
    const known = images.get(url);
    if (known) return;
    images.set(url, { ready: false });
    if (images.size > 300) {
      const oldest = images.keys().next().value;
      if (oldest !== url) images.delete(oldest);
    }
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      createImageBitmap(image)
        .then((bitmap) => {
          if (!images.has(url)) {
            bitmap.close();
            return;
          }
          if (worker) worker.postMessage({ type: 'image', url, bitmap }, [bitmap]);
          else engine?.setImage(url, bitmap);
        })
        .catch(() => {
          if (worker) worker.postMessage({ type: 'image-failed', url });
          else engine?.failImage(url);
        });
    };
    image.onerror = () => {
      if (worker) worker.postMessage({ type: 'image-failed', url });
      else engine?.failImage(url);
    };
    image.src = url;
  }

  // ------------------------------------------------------------ 渲染线程

  let worker = null;
  let engine = null;

  let surface = canvas;

  function startInline(target = surface) {
    const dpr = window.devicePixelRatio || 1;
    const backend = createBackend2D(target);
    engine = createEngine({
      backend,
      tex: createTextCache({ dpr }),
      scheduler: createScheduler({ maxWait: Number(settings.queueWait) || 1200 }),
      config: settings,
      bodyFont,
      onImageNeeded: (url) => ensureImage(url),
    });
    engine.setEnabled(enabled);
    engine.resize(host.clientWidth || 1, host.clientHeight || 1, dpr);
  }

  /// 画布交给 Worker 后不能再取 2D 上下文，回退时换一块新的。
  function replaceCanvas() {
    const next = document.createElement('canvas');
    next.className = 'danmaku-canvas';
    surface.replaceWith(next);
    surface = next;
    return next;
  }

  const canOffscreen = typeof canvas.transferControlToOffscreen === 'function' && typeof Worker === 'function';
  if (canOffscreen) {
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      const offscreen = canvas.transferControlToOffscreen();
      worker.postMessage({
        type: 'init',
        canvas: offscreen,
        config: settings,
        bodyFont,
        width: Math.max(1, host.clientWidth),
        height: Math.max(1, host.clientHeight),
        dpr: window.devicePixelRatio || 1,
      }, [offscreen]);
      worker.onmessage = (event) => {
        const message = event.data;
        if (message.type === 'stats') stats = { ...stats, ...message.data };
        else if (message.type === 'image-needed') ensureImage(message.data.url);
        else if (message.type === 'backend') stats.backend = message.data.name;
        else if (message.type === 'error') console.error('[danmaku]', message.data.message, message.data.stack);
      };
      worker.onerror = (event) => {
        // Worker 起不来时退回主线程，保证弹幕不消失。
        console.error('[danmaku] worker failed', event?.message || '');
        worker?.terminate();
        worker = null;
        startInline(replaceCanvas());
      };
    } catch (error) {
      console.error('[danmaku] worker unavailable', error);
      worker = null;
      startInline(replaceCanvas());
    }
  } else {
    startInline();
  }

  // ------------------------------------------------------------ 帧驱动

  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (destroyed || !enabled) return;
    const fps = Number(settings.fps) || 0;
    const interval = fps >= 10 ? 1000 / fps : 0;
    if (interval && lastPaint && now - lastPaint < interval * 0.9) return;
    lastPaint = now;
    if (worker) {
      worker.postMessage({ type: 'tick', now });
      if (now - lastStats > 1000) {
        lastStats = now;
        worker.postMessage({ type: 'stats' });
      }
    } else {
      engine?.tick(now);
    }
  }
  raf = requestAnimationFrame(loop);

  // ------------------------------------------------------------ 尺寸

  function resize() {
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    const dpr = window.devicePixelRatio || 1;
    if (worker) worker.postMessage({ type: 'resize', width, height, dpr });
    else engine?.resize(width, height, dpr);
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
    const now = performance.now();
    if (worker) worker.postMessage({ type: 'hover', x, y, now });
    else engine?.setHover(x, y, now);
  }
  function onMove(event) {
    hoverPoint = { x: event.clientX, y: event.clientY };
    if (hoveredQueued) return;
    hoveredQueued = true;
    requestAnimationFrame(flushHover);
  }
  function onLeave() {
    hoverPoint = null;
    if (worker) worker.postMessage({ type: 'hover-leave', now: performance.now() });
    else engine?.clearHover(performance.now());
  }
  hoverTarget.addEventListener('mousemove', onMove, { passive: true });
  hoverTarget.addEventListener('mouseleave', onLeave, { passive: true });

  // 字体就绪后位图要按最终字形重新光栅化。
  document.fonts?.ready.then(() => {
    if (destroyed) return;
    if (worker) worker.postMessage({ type: 'fonts-ready' });
    else engine?.fontsReady();
  }).catch(() => {});

  // ------------------------------------------------------------ 对外接口

  function applyConfig(next) {
    settings = { ...FALLBACK_CONFIG, ...(next || {}) };
    if (worker) worker.postMessage({ type: 'config', config: { ...settings, bodyFont } });
    else engine?.update({ ...settings, bodyFont });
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
    },
    /** 开关弹幕 */
    setEnabled(value) {
      enabled = Boolean(value);
      if (worker) worker.postMessage({ type: 'enabled', value: enabled });
      else engine?.setEnabled(enabled);
    },
    /** 清空屏上与队列 */
    clear() {
      if (worker) worker.postMessage({ type: 'clear' });
      else engine?.clear();
    },
    reset() {
      api.clear();
    },
    /** 调试用：取渲染线程的统计。 */
    requestStats() {
      if (worker) worker.postMessage({ type: 'stats' });
      return stats;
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
      cancelAnimationFrame(raf);
      if (resizeHandle) cancelAnimationFrame(resizeHandle);
      observer.disconnect();
      hoverTarget.removeEventListener('mousemove', onMove);
      hoverTarget.removeEventListener('mouseleave', onLeave);
      if (worker) {
        worker.postMessage({ type: 'destroy' });
        worker.terminate();
        worker = null;
      }
      engine?.destroy();
      engine = null;
      for (const entry of images.values()) entry.bitmap?.close?.();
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
  };

  return api;
}
