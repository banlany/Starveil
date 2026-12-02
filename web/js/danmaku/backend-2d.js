// 主线程 canvas 2D 渲染。只负责清屏与 drawImage，轨道与位置由 scheduler 决定。

export function createBackend2D(canvas) {
  const ctx = canvas.getContext('2d');
  const state = { dpr: 1, width: 0, height: 0 };

  function resize(width, height, dpr) {
    const next = Math.max(1, Math.min(3, dpr || 1));
    if (width === state.width && height === state.height && next === state.dpr) return;
    state.width = width;
    state.height = height;
    state.dpr = next;
    canvas.width = Math.max(1, Math.round(width * next));
    canvas.height = Math.max(1, Math.round(height * next));
    if (canvas.style) {
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    ctx.setTransform(next, 0, 0, next, 0, 0);
  }

  function render(items, fixed, now, opacity) {
    ctx.clearRect(0, 0, state.width, state.height);
    if (!items.length && !fixed.length) return;
    ctx.globalAlpha = opacity;

    for (const item of items) {
      if (!item.tex || item.exitAt <= now) continue;
      const rawX = item.W - (item.v * ((item.frozenAt || now) - item.born)) / 1000;
      if (rawX > state.width || rawX + item.w < 0) continue;
      // 位图按设备像素 1:1 绘制：横竖都吸附到设备像素栅格，否则文字发虚。
      // 位图四周留了描边余量，绘制时向外让出 pad。
      const pad = item.tex.pad || 0;
      const x = Math.round((rawX - pad) * state.dpr) / state.dpr;
      const y = Math.round((item.top - pad) * state.dpr) / state.dpr;
      ctx.drawImage(item.tex.canvas, x, y, item.tex.w, item.tex.h);
    }

    for (const item of fixed) {
      if (!item.tex || item.exitAt <= now) continue;
      const pad = item.tex.pad || 0;
      const x = Math.round(((state.width - item.tex.w) / 2) * state.dpr) / state.dpr;
      const y = Math.round((item.top - pad) * state.dpr) / state.dpr;
      ctx.drawImage(item.tex.canvas, x, y, item.tex.w, item.tex.h);
    }
    ctx.globalAlpha = 1;
  }

  function clear() {
    ctx.clearRect(0, 0, state.width, state.height);
  }

  return { resize, render, clear, state };
}
