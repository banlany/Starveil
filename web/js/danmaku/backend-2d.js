// 主线程 canvas 2D 渲染。只负责清屏与 drawImage，轨道与位置由 scheduler 决定。
// 全程用设备像素整数坐标：位图按设备像素生成，绘制时 1:1 贴上去，不经任何缩放。
// 一旦走分数坐标或缩放，浏览器就会对字形做双线性重采样，细笔画会发虚、断笔。

export function createBackend2D(canvas) {
  const ctx = canvas.getContext('2d');
  const state = { dpr: 1, width: 0, height: 0, deviceWidth: 1, deviceHeight: 1 };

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
  }

  function render(items, fixed, now, opacity) {
    ctx.clearRect(0, 0, state.deviceWidth, state.deviceHeight);
    if (!items.length && !fixed.length) return;
    ctx.globalAlpha = opacity;
    const dpr = state.dpr;

    for (const item of items) {
      if (!item.tex || item.exitAt <= now) continue;
      const rawX = item.W - (item.v * ((item.frozenAt || now) - item.born)) / 1000;
      if (rawX > state.width || rawX + item.w < 0) continue;
      // 位图四周留了描边余量，绘制时向外让出 pad。
      const pad = item.tex.pad || 0;
      ctx.drawImage(item.tex.canvas, Math.round((rawX - pad) * dpr), Math.round((item.top - pad) * dpr));
    }

    for (const item of fixed) {
      if (!item.tex || item.exitAt <= now) continue;
      // 位图左右各留了 pad，居中位图即居中文字。
      const pad = item.tex.pad || 0;
      const x = Math.round(((state.width - item.tex.w) / 2) * dpr);
      ctx.drawImage(item.tex.canvas, x, Math.round((item.top - pad) * dpr));
    }
    ctx.globalAlpha = 1;
  }

  function clear() {
    ctx.clearRect(0, 0, state.deviceWidth, state.deviceHeight);
  }

  return { resize, render, clear, state };
}
