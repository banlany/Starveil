// 性能面板的统计口径：间隔抖动、响应延迟分位与一次采样。
const IDLE_MS = 1200;

/// 间隔抖动率 = 最大偏差 / 平均间隔 × 100，用于呈现节拍参考。
export function intervalsJitter(values) {
  if (values.length < 10) return null;
  let sum = 0;
  for (const d of values) sum += d;
  const mean = sum / values.length;
  if (mean <= 0) return 0;
  let maxDev = 0;
  for (const d of values) {
    const dev = Math.abs(d - mean);
    if (dev > maxDev) maxDev = dev;
  }
  return Math.round((maxDev / mean) * 1000) / 10;
}

/// 主线程响应延迟的 95 分位，比平均值更能暴露偶发阻塞。
export function percentile95(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.floor(0.95 * (sorted.length - 1))]);
}

/// 一次采样。停帧超过 IDLE_MS 视为没有在渲染：弹幕关闭、屏上无弹幕或页面隐藏。
/// 停帧后渲染线程不再回传统计，active 等值会停在最后一次；必须跟随 idle 归零，
/// 否则面板拿旧值当「有弹幕」再拿归零的帧率判成卡顿。
export function sampleSnapshot({ stats, video, lastFrameWall, rafFps, presentJitter, mainLagP95, fpsLimit, now }) {
  const quality = video?.getVideoPlaybackQuality?.() || {};
  const idle = now - lastFrameWall > IDLE_MS;
  return {
    backend: stats.backend || '',
    active: idle ? 0 : stats.active,
    queued: stats.queued,
    sent: stats.sent || 0,
    dropped: stats.dropped,
    cached: stats.cached,
    tick: stats.tick ?? 0,
    gpuMs: stats.gpuMs ?? null,
    drawFps: idle ? 0 : stats.drawFps || 0,
    // 屏幕刷新率与出帧率对照：高刷屏上 drawFps 掉一半时约为 0.5。
    rafFps: idle ? 0 : rafFps,
    // 出帧节拍由渲染线程测，经 engine.stats 透传。
    submitJitter: idle ? null : stats.submitJitter ?? null,
    submitSpikes: idle ? null : stats.submitSpikes ?? null,
    presentJitter: idle ? null : presentJitter,
    mainLagP95: idle ? null : mainLagP95,
    fpsLimit,
    dropRate: idle ? 0 : stats.dropRate || 0,
    latency: stats.latency || { p50: 0, p95: 0, max: 0 },
    congestionWindowMs: stats.congestionWindowMs || 5000,
    clamp: idle ? 0 : stats.clamp || 0,
    droppedMs: idle ? 0 : stats.droppedMs || 0,
    canvasWidth: stats.canvasWidth || 0,
    canvasHeight: stats.canvasHeight || 0,
    dpr: stats.dpr || window.devicePixelRatio || 1,
    texDpr: stats.texDpr || 1,
    canvasScale: stats.canvasScale || 1,
    videoWidth: video?.videoWidth || 0,
    videoHeight: video?.videoHeight || 0,
    videoDropped: Number(quality.droppedVideoFrames) || 0,
    videoFrames: Number(quality.totalVideoFrames) || 0,
  };
}
