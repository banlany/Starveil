// 管线与实例缓冲：着色器、渲染管线、四边形实例缓冲，以及 GPU 时间戳查询。
// 每条弹幕一个实例（原点、尺寸、UV、alpha），一次 draw(4, 条数) 画完。

export const FLOATS_PER_INSTANCE = 9; // origin.xy size.xy uv.xyzw alpha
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

export function createPipeline({ device, format, state, hasTiming }) {
  // GPU 时间戳：begin/end 两个查询写进 resolve 缓冲，再拷到可读缓冲低频回收。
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

  let instanceBuffer = null;
  let instanceData = null;
  // 扩容或收缩后的旧缓冲留到下一帧再销毁，避开仍在执行的提交。
  const retired = [];
  let lowUsageFrames = 0;

  function allocate(capacity) {
    if (instanceBuffer) retired.push(instanceBuffer);
    instanceData = new Float32Array(FLOATS_PER_INSTANCE * capacity);
    instanceBuffer = device.createBuffer({
      size: instanceData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    lowUsageFrames = 0;
  }

  /// 实例缓冲在拿到画布上下文之后再建（拆分前就是这个顺序），由 index.js 在初始化末尾调用。
  function initBuffers() {
    allocate(256);
  }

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

  function flushRetired() {
    while (retired.length) retired.pop().destroy();
  }

  function writeResolution(deviceWidth, deviceHeight) {
    device.queue.writeBuffer(uniformBuffer, 0, new Float32Array([deviceWidth, deviceHeight, 0, 0]));
  }

  /// 本帧实例的实际包围盒。clear 仍作用整张画布（避免残影），但把光栅化锁到活动条带，
  /// 弹幕只占屏幕上方一小条时，大片空 tile 不进入实例绘制。
  function instanceBounds(count, deviceWidth, deviceHeight) {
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
    const right = Math.min(deviceWidth, Math.ceil(maxX));
    const bottom = Math.min(deviceHeight, Math.ceil(maxY));
    const w = right - x;
    const h = bottom - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  }

  /// 低频采样：有查询集、正在绘制、且没有未回收的读缓冲时计时。
  function shouldTime(count) {
    if (!querySet || count <= 0 || timingBusy) return false;
    timingFrame += 1;
    if (timingFrame < GPU_TIMING_INTERVAL) return false;
    timingFrame = 0;
    return true;
  }

  /// 时间戳只挂在真正绘制的 pass 上；清屏 pass 不采样。
  function timestampWrites(timed) {
    if (!timed || !querySet) return {};
    return { timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } };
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

  function destroy() {
    flushRetired();
    instanceBuffer?.destroy();
    uniformBuffer.destroy();
    querySet?.destroy();
    queryResolve?.destroy();
    timingRead?.destroy();
  }

  return {
    pipeline,
    uniformBuffer,
    get instanceBuffer() {
      return instanceBuffer;
    },
    get instanceData() {
      return instanceData;
    },
    initBuffers,
    ensureBuffer,
    flushRetired,
    writeResolution,
    instanceBounds,
    shouldTime,
    timestampWrites,
    submit,
    destroy,
  };
}
