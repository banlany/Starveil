// 图集：所有位图拼进一张纹理，按 shelf 分配，放满时扩容重建。
// 图集版本号递增后旧引用失效，render 会据此重填实例数据；位图缓存不需要清空。

const INIT_ATLAS_SIZE = 1024;
const MAX_ATLAS_SIZE = 4096;
const GUTTER = 1;

export function createAtlas({ device, pipeline, uniformBuffer }) {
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

  /// 每帧开始：允许本帧重建一次图集。
  function beginRender() {
    rebuiltThisFrame = false;
  }

  /// 每轮实例填充开始：清掉上一轮的重建标记。
  function beginRound() {
    atlasReset = false;
  }

  function didReset() {
    return atlasReset;
  }

  function clearCache() {
    buildAtlas();
  }

  function destroy() {
    atlasTexture?.destroy();
  }

  return {
    get version() {
      return version;
    },
    get bindGroup() {
      return bindGroup;
    },
    upload,
    beginRender,
    beginRound,
    didReset,
    clearCache,
    destroy,
  };
}
