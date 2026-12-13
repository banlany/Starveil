// 弹幕位图：把一条弹幕（文字段 + 表情段）预渲染成一张位图，绘制时只 drawImage。
// 重复弹幕（密集房间大量相同的文字）直接命中缓存，不重复光栅化。
// 位图按设备像素生成：字号放大到设备像素、每个字起点取整，字形落在整数像素网格上。

import { TEX_BUDGETS } from './config.js';

/// 每帧生成张数的基准：60Hz 为 3 张，按帧间隔缩放，165Hz 为 1 张。
const FRAME_ENTRIES = 3;
const FRAME_ENTRIES_AT = 1000 / 60;

/// 每帧生成耗时上限（毫秒）。高刷屏按帧间隔下调，避免光栅化吃掉半个帧预算。
const FRAME_BUDGET = 4;
const FRAME_BUDGET_RATIO = 0.3;

/// 同时等待固化的位图数上限。
const MAX_PENDING_BITMAPS = 8;

/// 量宽缓存的条数上限。每条只占一个键串与两个数值，比位图轻得多。
const SIZES_LIMIT = 800;

/// 描边颜色固定，与设置里的描边宽度配合。
const STROKE_COLOR = 'rgba(0, 0, 0, 1)';

/// 界面字体取自 body 计算后的 font-family；取不到时用同一串兜底，
/// 位图与主线程量宽必须用同一个字体栈，否则同一段文字会差出一两个字宽。
export function themeFontFamily() {
  try {
    const value = getComputedStyle(document.body).fontFamily;
    if (value && value.trim()) return value;
  } catch {
    /* 取不到就用兜底 */
  }
  return '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif';
}

function createCanvas(width, height) {
  // 主线程用普通 canvas：OffscreenCanvas 的合成是异步提交的，直接 drawImage 它
  // 会读到未完成的内容，表现为字形扭曲。普通 canvas 的 2D 绘制同步生效。
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return new OffscreenCanvas(width, height);
}

export function createTextCache({ dpr = 1, perf = 'balanced' } = {}) {
  const entries = new Map();
  // 量宽结果另存一份：颜色、描边、边框都不改变字宽，位图淘汰也不该让它失效。
  const sizes = new Map();
  const initial = TEX_BUDGETS[perf] || TEX_BUDGETS.balanced;
  // 复制一份：共享档位对象一旦被改写，其他实例的预算会跟着变。
  let budget = { entries: initial.entries, bytes: initial.bytes };
  let bytes = 0;
  let frameCount = 0;
  let frameStart = 0;
  // 本帧光栅化时间预算：由帧间隔自适应，60Hz 约 4ms，120Hz 约 2.5ms。
  let frameBudget = FRAME_BUDGET;
  let frameEntries = FRAME_ENTRIES;
  let pendingBitmaps = 0;

  // 量字宽的临时画布，与缓存分开。
  const measureCanvas = createCanvas(8, 8);
  const measureCtx = measureCanvas.getContext('2d');
  let measureFont = '';

  /// 字号放大到设备像素：字形按目标分辨率光栅化，避免生成后再缩放。
  function fontOf(style) {
    const size = Math.max(1, Math.round(style.fontSize * dpr));
    return `${style.weight || 400} ${size}px ${style.fontFamily}`;
  }

  function useFont(style) {
    const font = fontOf(style);
    if (font !== measureFont) {
      measureCtx.font = font;
      measureFont = font;
    }
  }

  /// 描边宽度取整到设备像素。
  function strokeDevice(style) {
    const width = Number(style.strokeWidth) || 0;
    if (width <= 0) return 0;
    return Math.max(1, Math.round(width * dpr));
  }

  /// 画一行文字。描边用字形副本向外铺一圈，等价于网页的 text-shadow：
  /// 字身内不落黑边，轮廓交界处也不会混出灰边。
  /// 一像素宽时只铺上下左右：斜向副本会把「田」这类小格子的角填满，字里透不出背景。
  function paintText(ctx, text, x, y, color, radius) {
    if (radius <= 0) {
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
      return;
    }
    const offsets = [
      [-radius, 0],
      [radius, 0],
      [0, -radius],
      [0, radius],
    ];
    if (radius > 1) {
      const diag = Math.round(radius * 0.7);
      offsets.push([-diag, -diag], [diag, -diag], [-diag, diag], [diag, diag]);
    }
    ctx.fillStyle = STROKE_COLOR;
    for (const [dx, dy] of offsets) ctx.fillText(text, x + dx, y + dy);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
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
      style.box || '',
      digest(segs),
    ].join('|');
  }

  /// 量宽的键：只留影响尺寸的属性。颜色、描边宽度与边框不改变字宽，
  /// 不进键里，命中率明显高于位图的键。
  function sizeKeyOf(segs, style) {
    let key = `${style.fontSize}|${style.weight}|${style.fontFamily}|${style.slotH}|`;
    for (const seg of segs) {
      key += seg.type === 'text' ? `t${seg.text}` : `i${seg.w}x${seg.h}`;
      key += '\u0001';
    }
    return key;
  }

  /// 排版：逐字推进，起始位置保留精确宽度，只在落笔时取整。
  /// 累加时取整会让每个字最多少半像素，长句末尾能压缩十几个像素，字与字叠在一起。
  function layout(segs, style) {
    useFont(style);
    const ops = [];
    let cursor = 0;
    for (const seg of segs) {
      if (seg.type === 'text') {
        for (const ch of seg.text) {
          ops.push({ ch, x: Math.round(cursor) });
          cursor += measureCtx.measureText(ch).width;
        }
      } else {
        const w = Math.max(1, Math.round(seg.w * dpr));
        const h = Math.max(1, Math.round(seg.h * dpr));
        ops.push({ seg, x: Math.round(cursor), w, h });
        cursor += seg.w * dpr;
      }
    }
    return { ops, widthDevice: Math.ceil(cursor) };
  }

  /// 量一条弹幕的尺寸。高度按最大段高与行高取大者。
  /// 只累加宽度，不建 ops 数组——那个数组只有光栅化用得上。
  function measure(segs, style) {
    const key = sizeKeyOf(segs, style);
    const cached = sizes.get(key);
    if (cached) return cached;
    useFont(style);
    let widthDevice = 0;
    let height = style.slotH;
    for (const seg of segs) {
      if (seg.type === 'text') {
        for (const ch of seg.text) widthDevice += measureCtx.measureText(ch).width;
      } else {
        widthDevice += seg.w * dpr;
        height = Math.max(height, seg.h);
      }
    }
    const size = {
      // 与 layout() 同一口径：先在设备像素上取整，再折算回 CSS 像素。
      w: Math.max(1, Math.ceil(Math.ceil(widthDevice) / dpr)),
      h: Math.max(1, Math.ceil(height)),
    };
    // 按插入顺序淘汰：弹幕文字集合在单场直播内有限，不必做 LRU。
    if (sizes.size >= SIZES_LIMIT) sizes.delete(sizes.keys().next().value);
    sizes.set(key, size);
    return size;
  }

  /// 每帧开始重置光栅化预算。时间取本线程时钟：主线程传入的帧时间与 Worker
  /// 的时间基准不同，混用会让预算判据永远不成立。
  /// frameMs 是主线程真实 rAF 间隔（非平滑时钟）：高刷屏按它压缩预算，留足时间提交绘制。
  function tick(frameMs = 0) {
    frameCount = 0;
    frameStart = performance.now();
    const interval = Number(frameMs);
    frameBudget =
      interval > 0 ? Math.min(FRAME_BUDGET, Math.max(1, interval * FRAME_BUDGET_RATIO)) : FRAME_BUDGET;
    frameEntries =
      interval > 0
        ? Math.max(1, Math.round((FRAME_ENTRIES * interval) / FRAME_ENTRIES_AT))
        : FRAME_ENTRIES;
  }

  function budgetLeft() {
    if (frameCount >= frameEntries) return false;
    if (pendingBitmaps >= MAX_PENDING_BITMAPS) return false;
    return performance.now() - frameStart < frameBudget;
  }

  /// 淘汰最久未用的位图。只解除引用：屏上弹幕仍持有自己的位图，不能就地清空画布，
  /// 否则正在飞的那几条会突然变空白。
  function evict() {
    while (entries.size > budget.entries || bytes > budget.bytes) {
      const oldest = entries.keys().next().value;
      const entry = entries.get(oldest);
      if (!entry) break;
      entries.delete(oldest);
      bytes -= entry.bytes;
    }
  }

  /// 本地弹幕的边框：方形描边加很淡的填充，满屏弹幕里一眼能认出自己发的那条。
  /// 文字与边框的间距由调用方算进 pad，边框不会切到字形。
  function paintBox(ctx, color, left, top, boxW, boxH, line) {
    const half = line / 2;
    ctx.save();
    // 方角：build() 里为文字描边设的 round 线帽不能带到这里。
    ctx.lineJoin = 'miter';
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = color;
    ctx.fillRect(left + half, top + half, boxW - line, boxH - line);
    ctx.globalAlpha = 1;
    ctx.lineWidth = line;
    ctx.strokeStyle = color;
    ctx.strokeRect(left + half, top + half, boxW - line, boxH - line);
    ctx.restore();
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
  /// 命中缓存不消耗预算：光栅化才是开销，重复弹幕不该占用每帧 3 张的额度。
  function build(segs, style, size, imageOf) {
    const key = keyOf(segs, style);
    const cached = get(key);
    if (cached) return cached;
    if (!budgetLeft()) return null;
    frameCount += 1;

    const { ops, widthDevice } = layout(segs, style);
    const radius = strokeDevice(style);
    // 带边框的条目四周要多留出边框的间距，位图本身就按这个外扩。
    const boxPad = style.box ? Math.max(3, Math.round(5 * dpr)) : 0;
    // 不描边时也留一像素：字形抗锯齿会溢出一半分像素，贴着位图边缘会被裁掉。
    const pad = Math.max(1, radius) + boxPad;
    const contentH = Math.max(1, Math.ceil(size.h * dpr));
    const width = Math.max(1, widthDevice + pad * 2);
    const height = Math.max(1, contentH + pad * 2);

    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = fontOf(style);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (style.box) {
      const line = Math.max(2, Math.round(2.5 * dpr));
      paintBox(ctx, style.box, pad - boxPad + line / 2, pad - boxPad + line / 2, widthDevice + boxPad * 2 - line, contentH + boxPad * 2 - line, line);
    }
    const baseY = pad + Math.round(contentH / 2);
    for (const op of ops) {
      const x = pad + op.x;
      if (op.ch !== undefined) {
        paintText(ctx, op.ch, x, baseY, style.color, radius);
      } else {
        const image = imageOf(op.seg.url);
        if (image) ctx.drawImage(image, x, pad + Math.round((contentH - op.h) / 2), op.w, op.h);
      }
    }
    const entry = {
      canvas,
      bitmap: null,
      bitmapDone: false,
      pad,
      padCss: pad / dpr,
      deviceW: width,
      deviceH: height,
      w: width / dpr,
      h: height / dpr,
      bytes: width * height * 4,
    };
    // 固化为不可变位图：2D 后端同帧 drawImage 直接读 OffscreenCanvas 会读到未提交的绘制命令。
    // 屏上弹幕持有条目，淘汰与 clear 只解除引用，位图由 GC 回收。
    if (typeof createImageBitmap === 'function') {
      pendingBitmaps += 1;
      createImageBitmap(canvas).then(
        (bitmap) => {
          pendingBitmaps -= 1;
          entry.bitmap = bitmap;
          entry.bitmapDone = true;
        },
        () => {
          pendingBitmaps -= 1;
          entry.failed = true;
          entry.bitmapDone = true;
        },
      );
    } else {
      entry.bitmapDone = true;
    }
    entries.set(key, entry);
    bytes += entry.bytes;
    evict();
    return entry;
  }

  /// 丢弃全部缓存。屏上弹幕保留自己的位图，直到离场。
  function clear() {
    entries.clear();
    sizes.clear();
    bytes = 0;
  }

  function setDpr(next) {
    const value = Math.max(1, Math.min(3, Number(next) || 1));
    if (value === dpr) return;
    dpr = value;
    clear();
    measureFont = '';
  }

  /// 切档位后按新预算裁掉最久未用的条目。entriesOverride 为 0 时取档位默认值。
  function setPerf(next, entriesOverride = 0) {
    const base = TEX_BUDGETS[next] || TEX_BUDGETS.balanced;
    const override = Math.round(Number(entriesOverride) || 0);
    const budget_ = override > 0
      ? { entries: override, bytes: Math.round((base.bytes * override) / base.entries) }
      : { entries: base.entries, bytes: base.bytes };
    if (budget_.entries === budget.entries && budget_.bytes === budget.bytes) return;
    budget = budget_;
    evict();
  }

  return {
    measure,
    build,
    tick,
    clear,
    setDpr,
    setPerf,
    get size() {
      return entries.size;
    },
    get bytes() {
      return bytes;
    },
  };
}
