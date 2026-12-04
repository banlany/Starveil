// 主线程 canvas 2D 渲染。只负责清屏与 drawImage，轨道与位置由 scheduler 决定。
// 位图按设备像素生成，轨道与位置按 CSS 像素算；浮点设备像素坐标直接交给 drawImage，
// 由浏览器合成器做亚像素插值，避免 JS 取整让弹幕在高刷屏上一顿一顿。
// imageSmoothingEnabled 始终开启：位图本身按高分辨率光栅化，插值只发生在合成阶段。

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
    // 亚像素坐标需要插值：整数像素快路径已移除，平滑必须始终开启。
    ctx.imageSmoothingEnabled = true;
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
      // 位图四周留了描边余量；贴图位置同步减去余量。
      // 亚像素坐标直接交给 drawImage，由浏览器合成器插值，避免 JS 取整造成跳格。
      const pad = (item.tex.pad || 0) * scale;
      const x = rawX * dpr - pad;
      const y = item.top * dpr - pad;
      if (scale === 1) ctx.drawImage(item.tex.bitmap, x, y);
      else ctx.drawImage(item.tex.bitmap, x, y, item.tex.deviceW * scale, item.tex.deviceH * scale);
      drawn += 1;
    }

    for (const item of fixed) {
      if (!item.tex || !item.tex.bitmap || item.exitAt <= now) continue;
      const pad = (item.tex.pad || 0) * scale;
      const w = item.tex.deviceW * scale;
      const x = (state.deviceWidth - w) / 2;
      const y = item.top * dpr - pad;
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

  function setSourceScale(scale) {
    sourceScale = Math.max(0.25, Math.min(3, Number(scale) || 1));
    ctx.imageSmoothingEnabled = true;
  }

  return { name: '2d', resize, setSourceScale, render, clear, state };
}
