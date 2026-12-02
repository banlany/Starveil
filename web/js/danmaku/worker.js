// 弹幕渲染 Worker：调度、位图、绘制全部在离屏画布上完成，主线程只收消息与转发帧。
// 消息见 index.js 顶部的协议说明。

import { createEngine } from './engine.js';
import { createScheduler } from './scheduler.js';
import { createTextCache } from './tex.js';
import { createBackend2D } from './backend-2d.js';
import { createBackendWebGPU } from './backend-webgpu.js';

let engine = null;
let backend = null;
let width = 1;
let height = 1;

function post(type, data) {
  self.postMessage({ type, data });
}

async function backendFor(canvas, settings) {
  const want = settings.renderer || 'auto';
  if (want !== '2d') {
    const gpu = await createBackendWebGPU(canvas, {
      onAtlasReset: () => engine?.fontsReady(),
    }).catch(() => null);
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

self.onmessage = async (event) => {
  try {
    await handle(event.data);
  } catch (error) {
    post('error', { message: String(error && error.message ? error.message : error), stack: String(error && error.stack ? error.stack : '') });
  }
};

async function handle(message) {
  switch (message.type) {
    case 'init': {
      width = message.width;
      height = message.height;
      backend = await backendFor(message.canvas, message.config);
      if (!backend) return;
      engine = createEngine({
        backend,
        tex: createTextCache({ dpr: message.dpr }),
        scheduler: createScheduler({ maxWait: Number(message.config.queueWait) || 1200 }),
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
    case 'tick':
      engine?.tick(message.now);
      break;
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
      engine?.setHover(message.x, message.y, message.now);
      break;
    case 'hover-leave':
      engine?.clearHover(message.now);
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
