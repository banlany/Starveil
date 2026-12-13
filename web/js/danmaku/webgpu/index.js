// WebGPU 后端入口：设备初始化、画布配置与 render 入口。
// 位图统一放进一张图集（atlas.js），每帧只更新实例缓冲（pipeline.js），一次 draw 画完整个弹幕层。
// 文字仍由 2D 光栅化，GPU 只负责合成；实例坐标是浮点设备像素，linear 采样做亚像素插值，
// 主线程与 Worker 都不做逐条绘制。

import { createPipeline, FLOATS_PER_INSTANCE } from './pipeline.js';
import { createAtlas } from './atlas.js';

/**
 * 创建 WebGPU 后端。不可用时返回 null，调用方回退 2D。
 * @param {OffscreenCanvas} canvas 已从主线程转移的画布
 */
export async function createBackendWebGPU(canvas) {
  if (typeof navigator === 'undefined' || !navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'low-power' }).catch(() => null);
  if (!adapter) return null;
  // 优先请求 timestamp-query；不支持或请求失败时退回普通设备，计时功能自动关闭。
  let device = null;
  if (adapter.features?.has('timestamp-query')) {
    device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] }).catch(() => null);
  }
  if (!device) device = await adapter.requestDevice().catch(() => null);
  if (!device) return null;

  const format = navigator.gpu.getPreferredCanvasFormat();
  // gpuMs 为 GPU 合成耗时（null 表示设备不支持时间戳查询）。
  const state = { width: 1, height: 1, dpr: 1, deviceWidth: 1, deviceHeight: 1, gpuMs: null };
  // 位图像素 → 画布像素的缩放比。位图按 texDpr 光栅化，画布按 canvasDpr 建，
  // 两者不等时实例尺寸与描边余量都要按这个比例换算。
  let sourceScale = 1;
  let configured = false;

  const hasTiming = Boolean(device.features?.has('timestamp-query'));
  const gpu = createPipeline({ device, format, state, hasTiming });
  const atlas = createAtlas({ device, pipeline: gpu.pipeline, uniformBuffer: gpu.uniformBuffer });

  // 取 webgpu 上下文放在最后：一旦拿到，这块画布就不能再退回 2D。
  const context = canvas.getContext('webgpu');
  if (!context) {
    device.destroy();
    return null;
  }
  context.configure({ device, format, alphaMode: 'premultiplied' });
  gpu.initBuffers();

  // 连续空屏时不再提交清屏命令。
  let painted = false;

  function resize(width, height, dpr) {
    // 画布可以低于 1（性能档位主动降分辨率），位图精度由 tex 侧单独控制。
    const next = Math.max(0.5, Math.min(3, dpr || 1));
    if (configured && width === state.width && height === state.height && next === state.dpr) return;
    configured = true;
    state.width = width;
    state.height = height;
    state.dpr = next;
    state.deviceWidth = Math.max(1, Math.round(width * next));
    state.deviceHeight = Math.max(1, Math.round(height * next));
    canvas.width = state.deviceWidth;
    canvas.height = state.deviceHeight;
    context.configure({ device, format, alphaMode: 'premultiplied' });
    gpu.writeResolution(state.deviceWidth, state.deviceHeight);
    painted = true;
  }

  function encodePass(encoder, loadOp, count, bounds, timed = false) {
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp,
          storeOp: 'store',
        },
      ],
      ...gpu.timestampWrites(timed),
    });
    if (bounds) pass.setScissorRect(bounds.x, bounds.y, bounds.w, bounds.h);
    if (count > 0) {
      pass.setPipeline(gpu.pipeline);
      pass.setBindGroup(0, atlas.bindGroup);
      pass.setVertexBuffer(0, gpu.instanceBuffer);
      pass.draw(4, count);
    }
    pass.end();
  }

  function render(items, fixed, now, opacity) {
    gpu.flushRetired();
    // 空屏判定必须在任何实例缓冲准备/命令提交之前：连集合都空时直接跳过整条流水线。
    if (!items.length && !fixed.length) {
      if (!painted) return;
      const encoder = device.createCommandEncoder();
      encodePass(encoder, 'clear', 0, null);
      gpu.submit(encoder, false);
      state.count = 0;
      painted = false;
      return;
    }
    const dpr = state.dpr;
    const scale = sourceScale;
    // 缓冲要在写入前分配：分配会重置实例数组，放到 push 之后会把首帧数据清零。
    gpu.ensureBuffer(items.length + fixed.length);
    let count = 0;
    const push = (entry, x, y, alpha) => {
      if (!entry) return false;
      atlas.upload(entry);
      if (entry.gpuVersion !== atlas.version) return false;
      const base = count * FLOATS_PER_INSTANCE;
      const data = gpu.instanceData;
      data[base] = x;
      data[base + 1] = y;
      data[base + 2] = entry.deviceW * scale;
      data[base + 3] = entry.deviceH * scale;
      data[base + 4] = entry.gpuU0;
      data[base + 5] = entry.gpuV0;
      data[base + 6] = entry.gpuU1;
      data[base + 7] = entry.gpuV1;
      data[base + 8] = alpha;
      count += 1;
      return true;
    };

    const fill = () => {
      count = 0;
      // 浮点设备像素直接进顶点缓冲：quad 的亚像素位置由光栅化器处理，
      // 不再在 JS 里 Math.round，消除高刷屏上每帧 1px 的量化抖动。
      for (const item of items) {
        if (!item.tex || item.exitAt <= now) continue;
        const rawX = item.W - (item.v * ((item.frozenAt || now) - item.born)) / 1000;
        if (rawX > state.width || rawX + item.w < 0) continue;
        const pad = (item.tex.pad || 0) * scale;
        push(item.tex, rawX * dpr - pad, item.top * dpr - pad, opacity);
      }
      for (const item of fixed) {
        if (!item.tex || item.exitAt <= now) continue;
        const pad = (item.tex.pad || 0) * scale;
        const w = item.tex.deviceW * scale;
        push(
          item.tex,
          (state.deviceWidth - w) / 2,
          item.top * dpr - pad,
          opacity,
        );
      }
    };

    // 图集放满时 upload 会重建图集，重建前写入的 uv 指向旧图集；重填一轮即可全部重传。
    atlas.beginRender();
    for (let round = 0; round < 2; round += 1) {
      atlas.beginRound();
      fill();
      if (!atlas.didReset()) break;
    }
    state.count = count;
    if (count === 0 && !painted) return;
    painted = count > 0;

    const encoder = device.createCommandEncoder();
    const bounds = count > 0 ? gpu.instanceBounds(count, state.deviceWidth, state.deviceHeight) : null;
    const timed = gpu.shouldTime(count);
    if (count > 0) {
      device.queue.writeBuffer(gpu.instanceBuffer, 0, gpu.instanceData, 0, count * FLOATS_PER_INSTANCE);
      encodePass(encoder, 'clear', count, bounds, timed);
    } else {
      encodePass(encoder, 'clear', 0, null);
    }
    gpu.submit(encoder, timed);
  }

  function clear() {
    const encoder = device.createCommandEncoder();
    encodePass(encoder, 'clear', 0, null);
    gpu.submit(encoder, false);
    state.count = 0;
    painted = false;
  }

  function clearCache() {
    atlas.clearCache();
  }

  function destroy() {
    // 释放顺序与拆分前一致：先回收上一帧留下的旧实例缓冲，再销毁图集与其余缓冲。
    gpu.flushRetired();
    atlas.destroy();
    gpu.destroy();
    device.destroy();
  }

  function setSourceScale(scale) {
    sourceScale = Math.max(0.25, Math.min(3, Number(scale) || 1));
  }

  return {
    name: 'webgpu',
    state,
    resize,
    setSourceScale,
    render,
    clear,
    clearCache,
    upload: atlas.upload,
    destroy,
  };
}
