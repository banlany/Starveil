// 弹幕渲染 Worker：调度、位图、绘制全部在离屏画布上完成，主线程只收消息与转发帧。
// 消息见 index.js 顶部的协议说明。
// 帧由主线程的 rAF tick 驱动（与 vsync 对齐）；主线程被拖住超过一个 tick 间隔时，
// 本线程自己补帧，canvas 的出帧节拍不再跟着主线程停顿。

import { createEngine } from './engine/index.js';
import { createScheduler } from './scheduler/index.js';
import { createTextCache } from './tex.js';
import { createBackend2D } from './backend-2d.js';
import { createBackendWebGPU } from './webgpu/index.js';
import { createFrameClock } from './clock.js';
import { QUEUE_WAIT_DEFAULT } from './config.js';

let engine = null;
let backend = null;
let width = 1;
let height = 1;
let idleNotified = false;

const clock = createFrameClock();
// 主线程允许出帧（弹幕开启、页面可见、未销毁）。
let allowed = true;
// 主线程最近一次 tick 的墙钟与间隔滑动平均：判断它是否还跟得上。
let lastTickAt = 0;
let lastDrawAt = 0;
let tickGap = 8;
// 限帧设置对应的最小间隔；自驱补帧时同样遵守。
let minGap = 0;
let selfTimer = 0;

function post(type, data) {
  self.postMessage({ type, data });
}

/// 出帧：返回屏上是否已经空了，空了就不再自驱，等主线程收 idle 停帧。
function draw(now, dt) {
  const idle = engine ? engine.tick(now, dt) : true;
  if (idle && !idleNotified) {
    idleNotified = true;
    post('idle', {});
  } else if (!idle) {
    idleNotified = false;
  }
  return idle;
}

/// 主线程连续掉队超过 2.5 个节拍才算掉队。轻微抖动不触发补帧，
/// 否则看门狗会与 tick 交错出帧，节拍改由 setTimeout 决定、脱离 vsync。
function behind() {
  return performance.now() - lastTickAt >= Math.max(tickGap * 2.5, minGap * 2, 8);
}

/// 出帧最小间隔，避免与上一次出帧贴得太近。
function tooSoon(wallNow) {
  return lastDrawAt > 0 && wallNow - lastDrawAt < Math.max(minGap, tickGap * 0.5);
}

/// 主线程没来 tick 时的补帧：自己推进时钟，节拍对齐主线程的 tick 间隔。
function selfDraw() {
  const wallNow = performance.now();
  const frame = clock.step(wallNow);
  lastDrawAt = wallNow;
  if (draw(frame.now, frame.dt)) {
    selfTimer = 0;
    return;
  }
  armSelfDraw(tickGap);
}

/// 安排下一次检查。delay 为空时按主线程节拍判定是否掉队；补帧期间传 tickGap 续帧。
function armSelfDraw(delay) {
  if (!engine || !allowed) return;
  clearTimeout(selfTimer);
  const wait = delay != null ? delay : Math.max(4, Math.max(tickGap * 2.5, minGap * 2, 8));
  const id = setTimeout(() => {
    // 已被后一次调用取代。
    if (selfTimer !== id) return;
    selfTimer = 0;
    if (!engine || !allowed) return;
    if (!behind()) return;
    // 贴得太近就等下一个完整节拍，不再 2ms 后补一帧造成极短帧。
    if (tooSoon(performance.now())) {
      armSelfDraw(Math.max(2, tickGap * 0.5));
      return;
    }
    selfDraw();
  }, wait);
  selfTimer = id;
}

async function backendFor(canvas, settings) {
  const want = settings.renderer || 'auto';
  if (want !== '2d') {
    const gpu = await createBackendWebGPU(canvas).catch(() => null);
    if (gpu) {
      post('backend', { name: 'webgpu' });
      return gpu;
    }
    if (want === 'webgpu') post('backend', { name: '2d', fallback: true });
    else post('backend', { name: '2d' });
  } else {
    post('backend', { name: '2d' });
  }
  return createBackend2D(canvas);
}

// 初始化要等 WebGPU 设备，期间主线程已经在推消息；串行队列保证消息顺序且不被丢弃。
const queue = [];
let pumping = false;

async function pump() {
  if (pumping) return;
  pumping = true;
  while (queue.length) {
    const message = queue.shift();
    try {
      await handle(message);
    } catch (error) {
      post('error', {
        message: String(error && error.message ? error.message : error),
        stack: String(error && error.stack ? error.stack : ''),
      });
    }
  }
  pumping = false;
}

self.onmessage = (event) => {
  const message = event.data;
  // 积压的帧只需最后一帧，队列里保留一条。
  if (message?.type === 'tick') {
    const index = queue.findIndex((queued) => queued.type === 'tick');
    if (index >= 0) {
      queue[index] = message;
      pump();
      return;
    }
  }
  queue.push(message);
  pump();
};

async function handle(message) {
  if (message.type !== 'tick') idleNotified = false;
  switch (message.type) {
    case 'init': {
      width = message.width;
      height = message.height;
      minGap = Number(message.config.fps) >= 10 ? 1000 / Number(message.config.fps) : 0;
      backend = await backendFor(message.canvas, message.config);
      if (!backend) return;
      engine = createEngine({
        backend,
        tex: createTextCache({ dpr: message.dpr, perf: message.config.perf }),
        scheduler: createScheduler({ maxWait: Number(message.config.queueWait) || QUEUE_WAIT_DEFAULT }),
        config: message.config,
        bodyFont: message.bodyFont,
        onImageNeeded: (url) => post('image-needed', { url }),
      });
      engine.resize(width, height, message.dpr);
      post('ready', { backend: backend.name || '2d' });
      break;
    }
    case 'config':
      minGap = Number(message.config.fps) >= 10 ? 1000 / Number(message.config.fps) : 0;
      engine?.update(message.config);
      break;
    case 'resize':
      width = message.width;
      height = message.height;
      engine?.resize(width, height, message.dpr);
      break;
    case 'run':
      allowed = true;
      idleNotified = false;
      clock.reset();
      lastTickAt = performance.now();
      armSelfDraw();
      break;
    case 'halt':
      allowed = false;
      clearTimeout(selfTimer);
      selfTimer = 0;
      break;
    case 'tick': {
      const wallNow = performance.now();
      if (lastTickAt) {
        const gap = wallNow - lastTickAt;
        if (gap > 0 && gap < 200) tickGap = tickGap * 0.75 + gap * 0.25;
      }
      lastTickAt = wallNow;
      if (!idleNotified) armSelfDraw();
      // 补帧刚出过一帧时整帧跳过：不推进时钟、不出帧，下一帧按完整墙钟间隔走。
      if (tooSoon(wallNow)) break;
      const frame = clock.step(wallNow);
      lastDrawAt = wallNow;
      draw(frame.now, frame.dt);
      break;
    }
    case 'send':
      engine?.send(message.message);
      break;
    case 'image':
      engine?.setImage(message.url, message.bitmap);
      break;
    case 'image-failed':
      engine?.failImage(message.url);
      break;
    case 'hover':
      engine?.setHover(message.x, message.y);
      break;
    case 'hover-leave':
      engine?.clearHover();
      break;
    case 'fonts-ready':
      engine?.fontsReady();
      break;
    case 'enabled':
      engine?.setEnabled(message.value);
      break;
    case 'clear':
      engine?.clear();
      break;
    case 'stats':
      if (engine) post('stats', { ...engine.stats(), ...clock.stats() });
      break;
    case 'destroy':
      clearTimeout(selfTimer);
      selfTimer = 0;
      allowed = false;
      engine?.destroy();
      engine = null;
      backend = null;
      self.close();
      break;
    default:
      break;
  }
}
