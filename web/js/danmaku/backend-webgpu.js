// WebGPU 后端：位图统一放进一张图集，每帧只更新实例缓冲，一次 draw 画完整个弹幕层。
// 文字仍由 2D 光栅化（结果与 2D 后端逐像素一致），GPU 只负责合成，主线程与 Worker 都不做逐条绘制。

const INIT_ATLAS_SIZE = 1024;
const MAX_ATLAS_SIZE = 4096;
const GUTTER = 1;
const FLOATS_PER_INSTANCE = 9; // origin.xy size.xy uv.xyzw alpha

const SHADER = `
struct Globals {
  resolution: vec2<f32>,
  pad: vec2<f32>,
};

@group(0) @binding(0) var<uniform> globals: Globals;
@group(0) @binding(1) var atlas: texture_2d<f32>;
@group(0) @binding(2) var atlasSampler: sampler;

struct Instance {
  @location(0) origin: vec2<f32>,
  @location(1) size: vec2<f32>,
  @location(2) uv: vec4<f32>,
  @location(3) alpha: f32,
};

struct VSOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) alpha: f32,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32, inst: Instance) -> VSOut {
  var corners = array<vec2<f32>, 4>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 1.0),
  );
  let corner = corners[vi];
  let px = inst.origin + corner * inst.size;
  var out: VSOut;
  out.position = vec4<f32>(
    px.x / globals.resolution.x * 2.0 - 1.0,
    1.0 - px.y / globals.resolution.y * 2.0,
    0.0,
    1.0,
  );
  out.uv = mix(inst.uv.xy, inst.uv.zw, corner);
  out.alpha = inst.alpha;
  return out;
}

@fragment
fn fs(input: VSOut) -> @location(0) vec4<f32> {
  let color = textureSample(atlas, atlasSampler, input.uv);
  return color * input.alpha;
}
`;

/**
 * 创建 WebGPU 后端。不可用时返回 null，调用方回退 2D。
 * @param {OffscreenCanvas} canvas 已从主线程转移的画布
 */
export async function createBackendWebGPU(canvas) {
  if (typeof navigator === 'undefined' || !navigator.gpu) return null;
  // 弹幕与视频共用一块 GPU 合成：优先独显，取不到再交给浏览器选。
  const adapter =
    (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null)) ||
    (await navigator.gpu.requestAdapter().catch(() => null));
  if (!adapter) return null;
  const device = await adapter.requestDevice().catch(() => null);
  if (!device) return null;

  const format = navigator.gpu.getPreferredCanvasFormat();
  const state = { width: 1, height: 1, dpr: 1, deviceWidth: 1, deviceHeight: 1 };
  let configured = false;

  const module = device.createShaderModule({ code: SHADER });

  // 顶点只描述四个角，实例数据按弹幕条数增长。
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module,
      entryPoint: 'vs',
      buffers: [
        {
          arrayStride: FLOATS_PER_INSTANCE * 4,
          stepMode: 'instance',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x2' },
            { shaderLocation: 1, offset: 8, format: 'float32x2' },
            { shaderLocation: 2, offset: 16, format: 'float32x4' },
            { shaderLocation: 3, offset: 32, format: 'float32' },
          ],
        },
      ],
    },
    fragment: {
      module,
      entryPoint: 'fs',
      targets: [
        {
          format,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        },
      ],
    },
    primitive: { topology: 'triangle-strip' },
  });

  const uniformBuffer = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  let atlasTexture = null;
  let bindGroup = null;
  let version = 0;
  let atlasSize = INIT_ATLAS_SIZE;
  let shelfX = 0;
  let shelfY = 0;
  let shelfH = 0;
  // render 期间图集重建时置位：本轮已写入的 uv 指向旧图集，要重填一轮。
  let atlasReset = false;
  // 每帧只允许重建一次；屏上条目总尺寸超过图集时，放不下的条目本帧跳过。
  let rebuiltThisFrame = false;

  const sampler = device.createSampler({
    magFilter: 'nearest',
    minFilter: 'nearest',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });

  function buildAtlas(size = atlasSize) {
    version += 1;
    atlasSize = size;
    shelfX = 0;
    shelfY = 0;
    shelfH = 0;
    atlasTexture?.destroy();
    atlasTexture = device.createTexture({
      size: [atlasSize, atlasSize],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: atlasTexture.createView() },
        { binding: 2, resource: sampler },
      ],
    });
  }

  buildAtlas();

  // 取 webgpu 上下文放在最后：一旦拿到，这块画布就不能再退回 2D。
  const context = canvas.getContext('webgpu');
  if (!context) {
    device.destroy();
    return null;
  }
  context.configure({ device, format, alphaMode: 'premultiplied' });

  function alloc(w, h) {
    // 四周留一像素空隙：图集里相邻位图紧挨时，采样的半像素误差会取到邻居的颜色，
    // 关掉描边后表现为文字边缘出现别的弹幕的彩色杂边。
    const needW = w + GUTTER * 2;
    const needH = h + GUTTER * 2;
    if (needW > atlasSize || needH > atlasSize) return null;
    if (shelfX + needW > atlasSize) {
      shelfX = 0;
      shelfY += shelfH;
      shelfH = 0;
    }
    if (shelfY + needH > atlasSize) return null;
    const rect = { x: shelfX + GUTTER, y: shelfY + GUTTER };
    shelfX += needW;
    shelfH = Math.max(shelfH, needH);
    return rect;
  }

  /// 位图写进图集。图集放满时扩容或重建，旧引用由版本号失效后重新上传。
  function upload(entry) {
    const source = entry?.bitmap || entry?.canvas;
    if (!source) return;
    if (entry.gpuVersion === version) return;
    let rect = alloc(entry.deviceW, entry.deviceH);
    if (!rect) {
      // 版本号递增后旧引用失效，render 会据此重填本帧实例数据，无需清空位图缓存。
      if (rebuiltThisFrame) return;
      const next = atlasSize < MAX_ATLAS_SIZE ? atlasSize * 2 : atlasSize;
      // 单条位图超过最大图集时扩容无用，跳过本条。
      if (next === atlasSize && (entry.deviceW + GUTTER * 2 > atlasSize || entry.deviceH + GUTTER * 2 > atlasSize)) return;
      rebuiltThisFrame = true;
      atlasReset = true;
      buildAtlas(next);
      rect = alloc(entry.deviceW, entry.deviceH);
      if (!rect) return;
    }
    // premultipliedAlpha 必须为 true：Canvas 2D 的像素本身是预乘的，
    // 按默认值 false 上传会被反预乘，字形边缘的覆盖率随之丢失，
    // 混合后每个半透明像素都变成实色，表现为无描边时文字边缘全是硬台阶。
    device.queue.copyExternalImageToTexture(
      { source },
      { texture: atlasTexture, origin: [rect.x, rect.y], premultipliedAlpha: true },
      { width: entry.deviceW, height: entry.deviceH },
    );
    entry.gpuVersion = version;
    entry.gpuU0 = rect.x / atlasSize;
    entry.gpuV0 = rect.y / atlasSize;
    entry.gpuU1 = (rect.x + entry.deviceW) / atlasSize;
    entry.gpuV1 = (rect.y + entry.deviceH) / atlasSize;
  }

  let instanceBuffer = null;
  let instanceData = null;
  // 扩容或收缩后的旧缓冲留到下一帧再销毁，避开仍在执行的提交。
  const retired = [];
  let lowUsageFrames = 0;
  // 连续空屏时不再提交清屏命令。
  let painted = false;

  function allocate(capacity) {
    if (instanceBuffer) retired.push(instanceBuffer);
    instanceData = new Float32Array(FLOATS_PER_INSTANCE * capacity);
    instanceBuffer = device.createBuffer({
      size: instanceData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    lowUsageFrames = 0;
  }

  allocate(256);

  function ensureBuffer(count) {
    const capacity = instanceData.length / FLOATS_PER_INSTANCE;
    if (count > capacity) {
      allocate(Math.max(256, count * 2));
      return;
    }
    if (capacity <= 256 || count * 4 >= capacity) {
      lowUsageFrames = 0;
      return;
    }
    lowUsageFrames += 1;
    if (lowUsageFrames >= 120) allocate(Math.max(256, count * 2));
  }

  function resize(width, height, dpr) {
    const next = Math.max(1, Math.min(3, dpr || 1));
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
    device.queue.writeBuffer(uniformBuffer, 0, new Float32Array([state.deviceWidth, state.deviceHeight, 0, 0]));
    painted = true;
  }

  function encodePass(encoder, loadOp, count) {
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp,
          storeOp: 'store',
        },
      ],
    });
    if (count > 0) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.setVertexBuffer(0, instanceBuffer);
      pass.draw(4, count);
    }
    pass.end();
  }

  function render(items, fixed, now, opacity) {
    while (retired.length) retired.pop().destroy();
    const dpr = state.dpr;
    // 缓冲要在写入前分配：分配会重置实例数组，放到 push 之后会把首帧数据清零。
    ensureBuffer(items.length + fixed.length);
    let count = 0;
    const push = (entry, x, y, alpha) => {
      if (!entry) return false;
      upload(entry);
      if (entry.gpuVersion !== version) return false;
      const base = count * FLOATS_PER_INSTANCE;
      const data = instanceData;
      data[base] = x;
      data[base + 1] = y;
      data[base + 2] = entry.deviceW;
      data[base + 3] = entry.deviceH;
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
      for (const item of items) {
        if (!item.tex || item.exitAt <= now) continue;
        const rawX = item.W - (item.v * ((item.frozenAt || now) - item.born)) / 1000;
        if (rawX > state.width || rawX + item.w < 0) continue;
        const pad = item.tex.pad || 0;
        push(item.tex, Math.round(rawX * dpr) - pad, Math.round(item.top * dpr) - pad, opacity);
      }
      for (const item of fixed) {
        if (!item.tex || item.exitAt <= now) continue;
        const pad = item.tex.pad || 0;
        push(
          item.tex,
          Math.round((state.deviceWidth - item.tex.deviceW) / 2),
          Math.round(item.top * dpr) - pad,
          opacity,
        );
      }
    };

    // 图集放满时 upload 会重建图集，重建前写入的 uv 指向旧图集；重填一轮即可全部重传。
    rebuiltThisFrame = false;
    for (let round = 0; round < 2; round += 1) {
      atlasReset = false;
      fill();
      if (!atlasReset) break;
    }
    state.count = count;
    if (count === 0 && !painted) return;
    painted = count > 0;

    const encoder = device.createCommandEncoder();
    if (count > 0) {
      device.queue.writeBuffer(instanceBuffer, 0, instanceData, 0, count * FLOATS_PER_INSTANCE);
      encodePass(encoder, 'clear', count);
    } else {
      encodePass(encoder, 'clear', 0);
    }
    device.queue.submit([encoder.finish()]);
  }

  function clear() {
    const encoder = device.createCommandEncoder();
    encodePass(encoder, 'clear', 0);
    device.queue.submit([encoder.finish()]);
    painted = false;
  }

  function clearCache() {
    buildAtlas();
  }

  function destroy() {
    while (retired.length) retired.pop().destroy();
    atlasTexture?.destroy();
    instanceBuffer?.destroy();
    uniformBuffer.destroy();
    device.destroy();
  }

  return { name: 'webgpu', state, resize, render, clear, clearCache, upload, destroy };
}
