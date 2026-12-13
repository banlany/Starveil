// 布局：把设置与画布尺寸落成轨道高、显示区域、位图/画布像素比与性能档，
// 再下发给位图缓存、后端与调度器。行高换算与描边判定取自 items 的样式快照。

import {
  clamp,
  FALLBACK_CONFIG,
  PERF_PROFILES,
  QUEUE_WAIT_DEFAULT,
  QUEUE_WAIT_MIN,
  SPEED_PX,
} from '../config.js';

/// 弹幕画布的设备像素上限。4K 屏按 dpr 2 建画布是 830 万像素，
/// 与视频一起每帧合成时占满显存带宽；超过上限就降 dpr，最低 1。
const MAX_CANVAS_PIXELS = 2_400_000;

export function createLayout(ctx, { currentSlotH, profile }) {
  function applyConfig() {
    const settings = ctx.settings;
    const slotH = currentSlotH();
    const area = clamp(Number(settings.area) || 40, 10, 100);
    const lines = Math.max(1, Number(settings.lines) || 10);
    // 区域定高度、行数定条数：轨道在整个显示区域里均分，行高只是轨道间距的下限。
    // 不这么做时，区域拉到 100%、只留两条轨道也只有顶部两行有弹幕。
    const regionH = Math.max(slotH, (ctx.height * area) / 100);
    const capacity = Math.max(1, Math.floor(regionH / slotH));
    const tracks = Math.min(lines, capacity);
    // 间距取整，字形落在整数像素上；至少一个行高，否则相邻轨道会叠字。
    const pitch = Math.max(slotH, Math.round(regionH / tracks));
    const perf = profile();
    // 位图按档位 dprCap 光栅化，保持字形锐利；画布再乘 canvasScale 降低合成分辨率。
    // 两者拆开后，降档只缩小「贴位图的那张画布」，不重新光栅化字形。
    const wanted = Math.min(ctx.pixelRatio, perf.dprCap);
    const fit = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, ctx.width * ctx.height));
    ctx.texDpr = Math.max(1, Math.min(wanted, fit));
    ctx.canvasDpr = Math.max(0.5, Math.min(3, ctx.texDpr * perf.canvasScale));
    ctx.tex.setPerf?.(settings.perf, settings.texCache);
    ctx.tex.setDpr(ctx.texDpr);
    ctx.backend.resize(ctx.width, ctx.height, ctx.canvasDpr);
    ctx.backend.setSourceScale?.(ctx.canvasDpr / ctx.texDpr);
    ctx.scheduler.configure({
      width: ctx.width,
      height: ctx.height,
      slotH,
      pitch,
      regionH,
      minSpace: perf.minSpace,
      baseSpeed: SPEED_PX[settings.speed] || SPEED_PX.normal,
      maxWait: clamp(Number(settings.queueWait) || QUEUE_WAIT_DEFAULT, QUEUE_WAIT_MIN, 10000),
    });
  }

  return { applyConfig };
}
