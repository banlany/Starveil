// 弹幕位图：把一条弹幕（文字段 + 表情段）预渲染成一张位图，绘制时只 drawImage。
// 重复弹幕（密集房间大量相同的文字）直接命中缓存，不重复光栅化。

/// 缓存条目上限。
const MAX_ENTRIES = 600;

/// 缓存字节上限，按位图实际占用估算。
const MAX_BYTES = 32 * 1024 * 1024;

/// 每帧最多生成的张数。
const FRAME_ENTRIES = 6;

/// 每帧生成耗时上限（毫秒）。
const FRAME_BUDGET = 4;

/// 描边颜色固定，与设置里的描边宽度配合。
const STROKE_COLOR = 'rgba(0, 0, 0, 0.85)';

function createCanvas(width, height) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function createTextCache({ dpr = 1 } = {}) {
  const entries = new Map();
  let bytes = 0;
  let frameCount = 0;
  let frameStart = 0;

  // 量宽度的临时画布，与缓存分开。
  const measureCanvas = createCanvas(8, 8);
  const measureCtx = measureCanvas.getContext('2d');
  let measureFont = '';

  function fontOf(style) {
    return `${style.weight || 400} ${style.fontSize}px ${style.fontFamily}`;
  }

  /// 段摘要：类型与内容决定位图是否可复用。
  function digest(segs) {
    let text = '';
    for (const seg of segs) {
      text += seg.type === 'text' ? `t${seg.text}` : `i${seg.url}:${seg.w}x${seg.h}`;
      text += '\u0001';
    }
    return text;
  }

  function keyOf(segs, style) {
    return [
      style.fontSize,
      style.weight,
      style.fontFamily,
      style.strokeWidth,
      style.color,
      digest(segs),
    ].join('|');
  }

  /// 量一条弹幕的像素尺寸。高度按最大段高与行高取大者。
  function measure(segs, style) {
    const font = fontOf(style);
    if (font !== measureFont) {
      measureCtx.font = font;
      measureFont = font;
    }
    let width = 0;
    let height = style.slotH;
    for (const seg of segs) {
      if (seg.type === 'text') {
        width += measureCtx.measureText(seg.text).width;
      } else {
        width += seg.w;
        height = Math.max(height, seg.h);
      }
    }
    return { w: Math.max(1, Math.ceil(width)), h: Math.max(1, Math.ceil(height)) };
  }

  function tick(now) {
    frameCount = 0;
    frameStart = now;
  }

  function budgetLeft() {
    if (frameCount >= FRAME_ENTRIES) return false;
    return performance.now() - frameStart < FRAME_BUDGET;
  }

  function evict() {
    while (entries.size > MAX_ENTRIES || bytes > MAX_BYTES) {
      const oldest = entries.keys().next().value;
      const entry = entries.get(oldest);
      if (!entry) break;
      entries.delete(oldest);
      bytes -= entry.bytes;
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
  }

  /// 取缓存；未命中返回 null 并更新 LRU 顺序。
  function get(key) {
    const entry = entries.get(key);
    if (!entry) return null;
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }

  /// 生成位图。超出本帧预算返回 null，调用方留到下一帧重试。
  function build(segs, style, size, imageOf) {
    if (!budgetLeft()) return null;
    frameCount += 1;
    const key = keyOf(segs, style);
    const cached = get(key);
    if (cached) return cached;

    // 描边向外溢出一半线宽，位图四周留出余量，否则边缘的描边会被裁掉。
    const pad = Math.min(4, Math.max(0, Math.ceil(style.strokeWidth / 2)));
    const width = Math.max(1, Math.ceil((size.w + pad * 2) * dpr));
    const height = Math.max(1, Math.ceil((size.h + pad * 2) * dpr));
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = fontOf(style);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (style.strokeWidth > 0) {
      ctx.strokeStyle = STROKE_COLOR;
      ctx.lineWidth = style.strokeWidth;
    }
    ctx.fillStyle = style.color;
    let x = pad;
    for (const seg of segs) {
      if (seg.type === 'text') {
        const y = pad + size.h / 2;
        if (style.strokeWidth > 0) ctx.strokeText(seg.text, x, y);
        ctx.fillText(seg.text, x, y);
        x += measureText(seg.text, style);
      } else {
        const image = imageOf(seg.url);
        if (image) ctx.drawImage(image, x, pad + (size.h - seg.h) / 2, seg.w, seg.h);
        x += seg.w;
      }
    }
    const entry = {
      canvas,
      pad,
      w: width / dpr,
      h: height / dpr,
      bytes: width * height * 4,
    };
    entries.set(key, entry);
    bytes += entry.bytes;
    evict();
    return entry;
  }

  /// 单段文本宽度，供生成位图时推进 x。
  function measureText(text, style) {
    const font = fontOf(style);
    if (font !== measureFont) {
      measureCtx.font = font;
      measureFont = font;
    }
    return measureCtx.measureText(text).width;
  }

  function clear() {
    for (const entry of entries.values()) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
    entries.clear();
    bytes = 0;
  }

  function setDpr(next) {
    const value = Math.max(1, Math.min(3, Number(next) || 1));
    if (value === dpr) return;
    dpr = value;
    clear();
    measureFont = '';
  }

  return {
    measure,
    build,
    tick,
    clear,
    setDpr,
    get size() {
      return entries.size;
    },
    get bytes() {
      return bytes;
    },
  };
}
