// 弹幕渲染路径：DOM 合成、离屏画布（Worker）、主线程画布。
// 启动、回退、切换与配置下发都在这里；渲染线程内部的调度与绘制见 engine.js。

import { QUEUE_WAIT_DEFAULT } from './config.js';
import { createEngine } from './engine/index.js';
import { createScheduler } from './scheduler/index.js';
import { createTextCache } from './tex.js';
import { createBackend2D } from './backend-2d.js';
import { createBackendDom } from './backend-dom.js';

/// 渲染线程初始化卡住或脚本起不来时，等这么久就改用主线程。
const READY_TIMEOUT = 3000;

/**
 * 创建渲染路径。
 * @param {object} options
 * @param {HTMLElement} options.container 弹幕容器（.danmaku-layer）
 * @param {() => object} options.getSettings 当前弹幕设置
 * @param {() => string} options.getBodyFont 当前界面字体
 * @param {() => boolean} options.isEnabled 弹幕开关
 * @param {object} options.imageStore 表情位图仓库
 * @param {(url: string) => void} options.ensureImage 请求主线程加载表情
 * @param {(data: object) => void} options.onStats 渲染线程上报的统计
 * @param {() => void} options.onWake 需要重新起帧
 * @param {() => void} options.onLoopChange 起停条件变化（就绪、空闲）
 * @param {(reason: string) => void} options.onFallback 回退到主线程
 */
export function createRuntime({
  container,
  getSettings,
  getBodyFont,
  isEnabled,
  isDestroyed,
  imageStore,
  ensureImage,
  onStats,
  onWake,
  onLoopChange,
  onFallback,
}) {
  const host = document.createElement('div');
  host.className = 'danmaku-canvas-host';
  let surface = document.createElement('canvas');
  surface.className = 'danmaku-canvas';
  host.appendChild(surface);
  container.appendChild(host);

  // 画布交给渲染线程后不能再取上下文，切回时必须换一块新的。
  let transferred = false;
  let worker = null;
  let engine = null;
  let domBackend = null;
  let workerReady = false;
  let fallbackTimer = 0;
  // 当前实际渲染路径（dom / canvas）；DOM 建不起来一次后本实例不再重试。
  let path = '';
  let domFailed = false;
  let lastRenderer = '';
  const canOffscreen =
    typeof surface.transferControlToOffscreen === 'function' && typeof Worker === 'function';

  const maxWait = () => Number(getSettings().queueWait) || QUEUE_WAIT_DEFAULT;

  function startInline(target = surface) {
    const dpr = window.devicePixelRatio || 1;
    const settings = getSettings();
    const backend = createBackend2D(target);
    engine = createEngine({
      backend,
      tex: createTextCache({ dpr, perf: settings.perf }),
      scheduler: createScheduler({ maxWait: maxWait() }),
      config: settings,
      bodyFont: getBodyFont(),
      onImageNeeded: (url) => ensureImage(url),
    });
    engine.setEnabled(isEnabled());
    engine.resize(host.clientWidth || 1, host.clientHeight || 1, dpr);
    path = 'canvas';
  }

  /// DOM 后端：文本与表情由浏览器排版，弹幕层没有画布，动画交给合成器。
  function startDom() {
    const settings = getSettings();
    surface.style.display = 'none';
    domBackend = createBackendDom(host);
    engine = createEngine({
      backend: domBackend,
      // 位图缓存只为 measure 服务，DOM 后端不生成位图。
      tex: createTextCache({ dpr: 1, perf: settings.perf }),
      scheduler: createScheduler({ maxWait: maxWait() }),
      config: settings,
      bodyFont: getBodyFont(),
      // 表情交给 <img> 自己加载，不走位图通路。
      onImageNeeded: null,
    });
    engine.setEnabled(isEnabled());
    engine.resize(host.clientWidth || 1, host.clientHeight || 1, 1);
    onStats({ backend: 'dom' });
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
    imageStore.clear();
    surface.style.display = '';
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
    if (isDestroyed()) return;
    worker?.terminate();
    worker = null;
    workerReady = false;
    clearTimeout(fallbackTimer);
    fallbackTimer = 0;
    // 表情位图已转移给旧线程，重新加载才能交给新的渲染引擎。
    imageStore.clear();
    startInline(replaceCanvas());
    onWake();
    if (reason) onFallback(reason);
  }

  function launchWorker(target) {
    const settings = getSettings();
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
        onLoopChange('ready');
      } else if (message.type === 'idle') {
        onLoopChange(message.type);
      } else if (message.type === 'stats') onStats(message.data);
      else if (message.type === 'image-needed') ensureImage(message.data.url);
      else if (message.type === 'backend') onStats({ backend: message.data.name });
      else if (message.type === 'error') console.error('[danmaku]', message.data.message, message.data.stack);
    };
    worker.onerror = (event) => {
      if (worker === instance) useInline(event?.message || '');
    };
    worker.postMessage({
      type: 'init',
      canvas: offscreen,
      config: settings,
      bodyFont: getBodyFont(),
      width: Math.max(1, host.clientWidth),
      height: Math.max(1, host.clientHeight),
      dpr: window.devicePixelRatio || 1,
    }, [offscreen]);
    workerReady = false;
    clearTimeout(fallbackTimer);
    fallbackTimer = setTimeout(() => {
      if (!workerReady) useInline('就绪超时');
    }, READY_TIMEOUT);
  }

  function startRender() {
    const renderer = getSettings().renderer;
    if (renderer === 'auto' || renderer === 'dom') {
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

  /// 切换渲染后端：WebGPU 与 2D 上下文互斥，必须换画布重建渲染线程。
  function restartWorker() {
    if (!worker) return;
    worker.terminate();
    worker = null;
    workerReady = false;
    clearTimeout(fallbackTimer);
    imageStore.clear();
    try {
      launchWorker(replaceCanvas());
    } catch (error) {
      useInline(error);
    }
  }

  /// 按当前设置决定重建、重启还是只下发配置。
  function apply() {
    const settings = getSettings();
    // 目标路径按「auto 也优先 DOM」解析；DOM 建不起来时固定走画布。
    const wantsDom = (settings.renderer === 'dom' || settings.renderer === 'auto') && !domFailed;
    if (path !== (wantsDom ? 'dom' : 'canvas')) {
      // DOM 后端在主线程，与离屏画布的渲染线程互斥，只能整层重建。
      const renderer = settings.renderer;
      disposeAll();
      lastRenderer = renderer;
      startRender();
      onWake();
      return;
    }
    const rendererChanged = settings.renderer !== lastRenderer;
    lastRenderer = settings.renderer;
    if (worker && rendererChanged) {
      restartWorker();
      return;
    }
    const payload = { ...settings, bodyFont: getBodyFont() };
    if (worker) worker.postMessage({ type: 'config', config: payload });
    else engine?.update(payload);
    onWake();
  }

  startRender();
  lastRenderer = getSettings().renderer;

  return {
    host,
    get engine() {
      return engine;
    },
    get worker() {
      return worker;
    },
    get ready() {
      return workerReady;
    },
    get path() {
      return path;
    },
    /// 表情位图就绪或失败：交给渲染线程，或直接写进主线程引擎。
    setImage(url, bitmap) {
      if (worker) worker.postMessage({ type: 'image', url, bitmap }, [bitmap]);
      else engine?.setImage(url, bitmap);
    },
    failImage(url) {
      if (worker) worker.postMessage({ type: 'image-failed', url });
      else engine?.failImage(url);
    },
    apply,
    dispose() {
      worker?.postMessage({ type: 'destroy' });
      disposeAll();
      host.remove();
    },
  };
}
