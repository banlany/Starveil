// 主线程 canvas 2D 渲染。只负责清屏与 drawImage，轨道与位置由 scheduler 决定。
// 位图按设备像素生成，轨道与位置按 CSS 像素算；1:1 时走整数像素贴图，保持字形锐利。
// 画布降分辨率档位下按 setSourceScale() 缩放贴图并开平滑：字形先在高分辨率光栅化，
// 再由合成阶段缩小，避免先在低分辨率生成位图导致细笔画发虚、断笔。

export function createBackend2D(canvas) {
  const ctx = canvas.getContext('2d');
  const state = { dpr: 1, width: 0, height: 0, deviceWidth: 1, deviceHeight: 1, count: 0 };
  // 位图像素 → 画布像素的缩放比。1:1 时走整数像素快路径，降分辨率时才缩放贴图。
  let sourceScale = 1;
  // 上一帧是否画过内容：连续空屏时不重复清屏。
  let painted = false;

  function resize(width, height, dpr) {
    const next = Math.max(0.5, Math.min(3, dpr || 1));
    if (width === state.width && height === state.height && next === state.dpr) return;
    state.width = width;
    state.height = height;
    state.dpr = next;
    // 画布尺寸取整后，样式尺寸按同一比例回写，设备像素与物理像素保持 1:1。
    const deviceWidth = Math.max(1, Math.round(width * next));
    const deviceHeight = Math.max(1, Math.round(height * next));
    canvas.width = deviceWidth;
    canvas.height = deviceHeight;
    state.deviceWidth = deviceWidth;
    state.deviceHeight = deviceHeight;
    if (canvas.style) {
      canvas.style.width = `${deviceWidth / next}px`;
      canvas.style.height = `${deviceHeight / next}px`;
    }
    ctx.imageSmoothingEnabled = false;
    painted = false;
  }

  function render(items, fixed, now, opacity) {
    if (!items.length && !fixed.length && !painted) {
      state.count = 0;
      return;
    }
    ctx.clearRect(0, 0, state.deviceWidth, state.deviceHeight);
    if (!items.length && !fixed.length) {
      state.count = 0;
      painted = false;
      return;
    }
    ctx.globalAlpha = opacity;
    const dpr = state.dpr;
    const scale = sourceScale;
    let drawn = 0;

    for (const item of items) {
      if (!item.tex || !item.tex.bitmap || item.exitAt <= now) continue;
      const rawX = item.W - (item.v * ((item.frozenAt || now) - item.born)) / 1000;
      if (rawX > state.width || rawX + item.w < 0) continue;
      // 位图四周留了描边余量；文字原点按设备像素取整，贴图位置同步减去余量。
      const pad = Math.round((item.tex.pad || 0) * scale);
      const x = Math.round(rawX * dpr) - pad;
      const y = Math.round(item.top * dpr) - pad;
      if (scale === 1) ctx.drawImage(item.tex.bitmap, x, y);
      else ctx.drawImage(item.tex.bitmap, x, y, item.tex.deviceW * scale, item.tex.deviceH * scale);
      drawn += 1;
    }

    for (const item of fixed) {
      if (!item.tex || !item.tex.bitmap || item.exitAt <= now) continue;
      const pad = Math.round((item.tex.pad || 0) * scale);
      const w = item.tex.deviceW * scale;
      const x = Math.round((state.deviceWidth - w) / 2);
      const y = Math.round(item.top * dpr) - pad;
      if (scale === 1) ctx.drawImage(item.tex.bitmap, x, y);
      else ctx.drawImage(item.tex.bitmap, x, y, w, item.tex.deviceH * scale);
      drawn += 1;
    }
    ctx.globalAlpha = 1;
    state.count = drawn;
    painted = drawn > 0;
  }

  function clear() {
    ctx.clearRect(0, 0, state.deviceWidth, state.deviceHeight);
    state.count = 0;
    painted = false;
  }

  /// 缩放贴图时开平滑，否则整数像素 1:1 贴图保持锐利。
  function setSourceScale(scale) {
    sourceScale = Math.max(0.25, Math.min(3, Number(scale) || 1));
    ctx.imageSmoothingEnabled = sourceScale < 1;
  }

  return { name: '2d', resize, setSourceScale, render, clear, state };
}
