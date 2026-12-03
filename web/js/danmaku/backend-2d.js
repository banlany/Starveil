// 主线程 canvas 2D 渲染。只负责清屏与 drawImage，轨道与位置由 scheduler 决定。
// 全程用设备像素整数坐标：位图按设备像素生成，绘制时 1:1 贴上去，不经任何缩放。
// 一旦走分数坐标或缩放，浏览器就会对字形做双线性重采样，细笔画会发虚、断笔。

export function createBackend2D(canvas) {
  const ctx = canvas.getContext('2d');
  const state = { dpr: 1, width: 0, height: 0, deviceWidth: 1, deviceHeight: 1 };
  // 上一帧是否画过内容：连续空屏时不重复清屏。
  let painted = false;

  function resize(width, height, dpr) {
    const next = Math.max(1, Math.min(3, dpr || 1));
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
    if (!items.length && !fixed.length && !painted) return;
    ctx.clearRect(0, 0, state.deviceWidth, state.deviceHeight);
    if (!items.length && !fixed.length) {
      painted = false;
      return;
    }
    ctx.globalAlpha = opacity;
    const dpr = state.dpr;
    let drawn = 0;

    for (const item of items) {
      if (!item.tex || !item.tex.bitmap || item.exitAt <= now) continue;
      const rawX = item.W - (item.v * ((item.frozenAt || now) - item.born)) / 1000;
      if (rawX > state.width || rawX + item.w < 0) continue;
      // 位图四周留了描边余量；文字原点按设备像素取整，贴图位置同步减去余量。
      const pad = item.tex.pad || 0;
      ctx.drawImage(item.tex.bitmap, Math.round(rawX * dpr) - pad, Math.round(item.top * dpr) - pad);
      drawn += 1;
    }

    for (const item of fixed) {
      if (!item.tex || !item.tex.bitmap || item.exitAt <= now) continue;
      const pad = item.tex.pad || 0;
      const x = Math.round((state.deviceWidth - item.tex.deviceW) / 2);
      ctx.drawImage(item.tex.bitmap, x, Math.round(item.top * dpr) - pad);
      drawn += 1;
    }
    ctx.globalAlpha = 1;
    painted = drawn > 0;
  }

  function clear() {
    ctx.clearRect(0, 0, state.deviceWidth, state.deviceHeight);
    painted = false;
  }

  return { name: '2d', resize, render, clear, state };
}
