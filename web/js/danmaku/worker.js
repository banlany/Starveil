// 弹幕渲染 Worker：调度、位图、绘制全部在离屏画布上完成，主线程只收消息与转发帧。
// 消息见 index.js 顶部的协议说明。

import { createEngine } from './engine.js';
import { createScheduler } from './scheduler.js';
import { createTextCache } from './tex.js';
import { createBackend2D } from './backend-2d.js';
import { createBackendWebGPU } from './backend-webgpu.js';
import { QUEUE_WAIT_DEFAULT } from './config.js';

let engine = null;
let backend = null;
let width = 1;
let height = 1;
let idleNotified = false;

function post(type, data) {
  self.postMessage({ type, data });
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
  // 初始化积压的帧只需最后一帧，队列里保留一条。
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
      engine?.update(message.config);
      break;
    case 'resize':
      width = message.width;
      height = message.height;
      engine?.resize(width, height, message.dpr);
      break;
    case 'tick': {
      const idle = engine ? engine.tick(message.now, message.dt || 0) : true;
      if (idle && !idleNotified) {
        idleNotified = true;
        post('idle', {});
      } else if (!idle) {
        idleNotified = false;
      }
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
      if (engine) post('stats', engine.stats());
      break;
    case 'destroy':
      engine?.destroy();
      engine = null;
      backend = null;
      self.close();
      break;
    default:
      break;
  }
};
