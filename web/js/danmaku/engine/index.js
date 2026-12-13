// 弹幕引擎入口：tick/render 编排与对外 API，不碰 DOM。
// 主线程（回退）与 Worker（默认）共用同一份实现。
// 时钟由外部驱动：主线程每帧发一次 tick，位置全部按时间戳计算。
//
// 状态集中在 ctx 里，按职责分给同目录模块：
// items（成条、样式与尺寸快照、位图准备、重复合并计数）、
// layout（轨道高/区域/像素比与性能档）、stats（出帧节拍与统计快照）。

import { FALLBACK_CONFIG, clamp, normalizeSpeed } from '../config.js';
import { createItems } from './items.js';
import { createLayout } from './layout.js';
import { createStats } from './stats.js';

/// 默认字体族：取不到界面字体时使用。
export const FALLBACK_FONT =
  '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif';

/**
 * 创建引擎。
 * @param {object} options
 * @param {object} options.backend 渲染后端（2d / webgpu）
 * @param {object} options.tex 位图缓存
 * @param {object} options.scheduler 轨道调度
 * @param {object} options.config 初始设置
 * @param {string} options.bodyFont 界面字体，作为设置字体不存在时的回退
 * @param {(images: number) => void} [options.onImageNeeded] 需要主线程加载的表情地址
 */
export function createEngine({ backend, tex, scheduler, config = null, bodyFont = '', onImageNeeded = null }) {
  const ctx = {
    backend,
    tex,
    scheduler,
    onImageNeeded,
    settings: { ...FALLBACK_CONFIG, ...(config || {}) },
    bodyFamily: bodyFont || FALLBACK_FONT,
    enabled: true,
    destroyed: false,
    // 自增 id，不复用。
    seq: 0,
    familyCache: null,
    hovered: null,
    // 最近一帧的时间戳，入队时间与调度共用一个时钟。
    clock: 0,
    width: 1,
    height: 1,
    pixelRatio: 1,
    // 位图光栅化 dpr 与画布合成 dpr 分开记：前者决定字形锐利度，后者决定显存带宽。
    texDpr: 1,
    canvasDpr: 1,
    // 上一帧的渲染耗时，弹幕性能面板读取。
    lastTickMs: 0,
    // 真正画出弹幕的帧率（区别于 rAF 频率）与上屏延迟，按渲染线程的帧时钟统计。
    drawFrames: 0,
    drawFps: 0,
    fpsWindow: 0,
    // 出帧节拍：渲染线程相邻两帧的墙钟间隔，按最近 1 秒取窗口。
    lastSubmitAt: 0,
    submitGaps: [],
    /// 表情位图：由主线程加载后转交，未就绪的弹幕不上屏。
    /// 位图所有权在引擎里，淘汰、覆盖与销毁都要 close。
    images: new Map(),
    /// 重复弹幕合并：合并键 → 屏上那条。条目离场或窗口过期就摘掉，下次从 ×1 重新计。
    merges: new Map(),
    /// 计数变过、位图还没跟上的条目。只有命中合并才入列，避免每帧遍历整张合并表。
    dirtyMerges: new Set(),
    lastMergePrune: 0,
  };
  ctx.settings.speed = normalizeSpeed(ctx.settings.speed);

  const items = createItems(ctx);
  const layout = createLayout(ctx, items);
  const stats = createStats(ctx);

  const api = {
    /** 画布尺寸与像素比变化时重算轨道。 */
    resize(nextWidth, nextHeight, dpr) {
      ctx.width = Math.max(1, nextWidth);
      ctx.height = Math.max(1, nextHeight);
      ctx.pixelRatio = Math.min(3, Math.max(1, Number(dpr) || 1));
      layout.applyConfig();
      if (ctx.clock > 0) scheduler.rescaleWidth(ctx.clock);
    },
    /** 应用新的弹幕设置；已上屏的弹幕保持原有快照。 */
    update(next) {
      const previous = ctx.settings;
      const nextBody = String(next?.bodyFont || ctx.bodyFamily);
      const fontChanged = nextBody !== ctx.bodyFamily;
      ctx.settings = { ...FALLBACK_CONFIG, ...(next || {}) };
      ctx.settings.speed = normalizeSpeed(ctx.settings.speed);
      ctx.bodyFamily = nextBody;
      if (fontChanged || previous.fontFamily !== ctx.settings.fontFamily) items.resetTextCache();
      layout.applyConfig();
    },
    /** 立刻交给调度；放不下时排队，超过等待上限才丢弃。 */
    send(message) {
      if (ctx.destroyed || !ctx.enabled) return;
      items.send(message);
    },
    /** 表情图就绪。 */
    setImage(url, bitmap) {
      items.setImage(url, bitmap);
    },
    failImage(url) {
      items.failImage(url);
    },
    /** 一帧：光栅化预算、调度、绘制。返回屏上与队列是否全空。 */
    tick(now, frameMs = 0) {
      if (ctx.destroyed || !ctx.enabled) return true;
      const started = performance.now();
      ctx.clock = now;
      // 真实 rAF 间隔交给光栅化预算，平滑后的时钟只用于位置与调度。
      tex.tick(frameMs);
      scheduler.step(now, items.prepare);
      items.refreshMerges();
      items.pruneMerges(now);
      backend.render(
        scheduler.items,
        scheduler.fixed,
        now,
        clamp((Number(ctx.settings.opacity) || 95) / 100, 0.1, 1),
      );
      if (backend.state?.count > 0) stats.recordDrawnFrame();
      stats.recordSubmitGap(started);
      stats.updateDrawFps();
      ctx.lastTickMs = performance.now() - started;
      return (
        scheduler.items.length === 0 &&
        scheduler.fixed.length === 0 &&
        scheduler.pending.length === 0
      );
    },
    /** 命中检测坐标相对画布左上角；时钟取最近一帧，与绘制位置一致。 */
    setHover(x, y) {
      if (ctx.destroyed || !ctx.enabled || ctx.clock <= 0) return;
      const hit = scheduler.hitTest(x, y, ctx.clock);
      if (hit === ctx.hovered) return;
      if (ctx.hovered) scheduler.unfreeze(ctx.hovered, ctx.clock);
      ctx.hovered = hit;
      if (ctx.hovered) scheduler.freeze(ctx.hovered, ctx.clock);
    },
    clearHover() {
      if (!ctx.hovered || ctx.clock <= 0) return;
      scheduler.unfreeze(ctx.hovered, ctx.clock);
      ctx.hovered = null;
    },
    setEnabled(value) {
      ctx.enabled = Boolean(value);
      // 关闭期间没有 tick，恢复后入队时间按首帧重算，避免旧时钟把新弹幕判成超时。
      ctx.clock = 0;
      if (!ctx.enabled) {
        ctx.hovered = null;
        scheduler.clear();
        ctx.merges.clear();
        ctx.dirtyMerges.clear();
        ctx.lastMergePrune = 0;
        backend.clear();
      }
    },
    clear() {
      ctx.hovered = null;
      scheduler.clear();
      ctx.merges.clear();
      ctx.dirtyMerges.clear();
      ctx.lastMergePrune = 0;
      backend.clear();
    },
    /** 字体就绪：位图要按最终字形重新光栅化。 */
    fontsReady() {
      items.resetTextCache();
    },
    stats() {
      return stats.stats();
    },
    destroy() {
      ctx.destroyed = true;
      scheduler.clear();
      tex.clear();
      for (const entry of ctx.images.values()) entry.bitmap?.close?.();
      ctx.images.clear();
      backend.destroy?.();
    },
    get items() {
      return scheduler.items;
    },
    get fixed() {
      return scheduler.fixed;
    },
    get settings() {
      return ctx.settings;
    },
    get clock() {
      return ctx.clock;
    },
  };

  return api;
}
