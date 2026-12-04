// WebGPU 后端：位图统一放进一张图集，每帧只更新实例缓冲，一次 draw 画完整个弹幕层。
// 文字仍由 2D 光栅化，GPU 只负责合成；实例坐标是浮点设备像素，linear 采样做亚像素插值，
// 主线程与 Worker 都不做逐条绘制。

const INIT_ATLAS_SIZE = 1024;
const MAX_ATLAS_SIZE = 4096;
const GUTTER = 1;
const FLOATS_PER_INSTANCE = 9; // origin.xy size.xy uv.xyzw alpha
/// GPU 合成耗时采样间隔（帧）。每帧 mapAsync 会反过来拖慢提交，按需低频读取。
const GPU_TIMING_INTERVAL = 30;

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

  // GPU 时间戳：begin/end 两个查询写进 resolve 缓冲，再拷到可读缓冲低频回收。
  const hasTiming = Boolean(device.features?.has('timestamp-query'));
  let querySet = null;
  let queryResolve = null;
  let timingRead = null;
  let timingBusy = false;
  let timingFrame = 0;
  if (hasTiming) {
    try {
      querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
      queryResolve = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      timingRead = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
    } catch {
      // 驱动声明支持但创建失败时按不支持处理，绘制本身不受影响。
      querySet = null;
    }
  }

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

  // linear 让亚像素 quad 位置在采样时插值，弹幕连续移动而不是按整数像素跳格。
  // 图集每条之间留了 1px gutter，UV 不会越界采到邻居。
  const sampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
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
    // 位图固化失败时不能回落用 canvas：OffscreenCanvas 的绘制是异步提交的，
    // 作为 copyExternalImageToTexture 的源会读到未完成的内容。
    if (!entry || entry.failed) return;
    const source = entry.bitmap || entry.canvas;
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
    device.queue.writeBuffer(uniformBuffer, 0, new Float32Array([state.deviceWidth, state.deviceHeight, 0, 0]));
    painted = true;
  }

  /// 本帧实例的实际包围盒。clear 仍作用整张画布（避免残影），但把光栅化锁到活动条带，
  /// 弹幕只占屏幕上方一小条时，大片空 tile 不进入实例绘制。
  function instanceBounds(count) {
    if (!count) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < count; i += 1) {
      const base = i * FLOATS_PER_INSTANCE;
      const x = instanceData[base];
      const y = instanceData[base + 1];
      const w = instanceData[base + 2];
      const h = instanceData[base + 3];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + w > maxX) maxX = x + w;
      if (y + h > maxY) maxY = y + h;
    }
    const x = Math.max(0, Math.floor(minX));
    const y = Math.max(0, Math.floor(minY));
    const right = Math.min(state.deviceWidth, Math.ceil(maxX));
    const bottom = Math.min(state.deviceHeight, Math.ceil(maxY));
    const w = right - x;
    const h = bottom - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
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
      // 时间戳只挂在真正绘制的 pass 上；清屏 pass 不采样。
      ...(timed && querySet
        ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } }
        : {}),
    });
    if (bounds) pass.setScissorRect(bounds.x, bounds.y, bounds.w, bounds.h);
    if (count > 0) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.setVertexBuffer(0, instanceBuffer);
      pass.draw(4, count);
    }
    pass.end();
  }

  /// 提交命令；timed 时把渲染 pass 的时间戳解析回 CPU。mapAsync 异步进行，不阻塞本帧。
  function submit(encoder, timed) {
    if (!timed) {
      device.queue.submit([encoder.finish()]);
      return;
    }
    encoder.resolveQuerySet(querySet, 0, 2, queryResolve, 0);
    encoder.copyBufferToBuffer(queryResolve, 0, timingRead, 0, 16);
    device.queue.submit([encoder.finish()]);
    timingBusy = true;
    // 老 WebView 可能还没有暴露 GPUMapMode 全局；READ 的固定值是 1。
    const mapRead = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1;
    timingRead
      .mapAsync(mapRead)
      .then(() => {
        try {
          const values = new BigUint64Array(timingRead.getMappedRange().slice(0));
          let delta = Number(values[1] - values[0]);
          // 时间戳是 32 位纳秒计数，回绕时补一个周期。
          if (delta < 0) delta += 4294967296;
          state.gpuMs = Math.round(delta / 10000) / 100;
        } catch {
          /* 设备丢失或缓冲失效时保留上一次读数 */
        }
        timingRead.unmap();
        timingBusy = false;
      })
      .catch(() => {
        timingBusy = false;
      });
  }

  function render(items, fixed, now, opacity) {
    while (retired.length) retired.pop().destroy();
    // 空屏判定必须在任何实例缓冲准备/命令提交之前：连集合都空时直接跳过整条流水线。
    if (!items.length && !fixed.length) {
      if (!painted) return;
      const encoder = device.createCommandEncoder();
      encodePass(encoder, 'clear', 0, null);
      submit(encoder, false);
      state.count = 0;
      painted = false;
      return;
    }
    const dpr = state.dpr;
    const scale = sourceScale;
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
    const bounds = count > 0 ? instanceBounds(count) : null;
    // 低频采样：有查询集、正在绘制、且没有未回收的读缓冲时计时。
    let timed = false;
    if (querySet && count > 0 && !timingBusy) {
      timingFrame += 1;
      if (timingFrame >= GPU_TIMING_INTERVAL) {
        timed = true;
        timingFrame = 0;
      }
    }
    if (count > 0) {
      device.queue.writeBuffer(instanceBuffer, 0, instanceData, 0, count * FLOATS_PER_INSTANCE);
      encodePass(encoder, 'clear', count, bounds, timed);
    } else {
      encodePass(encoder, 'clear', 0, null);
    }
    submit(encoder, timed);
  }

  function clear() {
    const encoder = device.createCommandEncoder();
    encodePass(encoder, 'clear', 0, null);
    submit(encoder, false);
    state.count = 0;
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
    querySet?.destroy();
    queryResolve?.destroy();
    timingRead?.destroy();
    device.destroy();
  }

  function setSourceScale(scale) {
    sourceScale = Math.max(0.25, Math.min(3, Number(scale) || 1));
  }

  return { name: 'webgpu', state, resize, setSourceScale, render, clear, clearCache, upload, destroy };
}
