// 出帧统计：间隔抖动、超标率与对外快照（stats()）。
// 采样按渲染线程墙钟做，窗口只看最近 1 秒；位置本身只依赖帧时钟，这些读数不参与位移。

/// 出帧节拍：相邻两帧的墙钟间隔，按最近 1 秒取窗口。
const SUBMIT_WINDOW_MS = 1000;

export function createStats(ctx) {
  /// 间隔抖动率 = 平均绝对偏差 / 平均间隔 × 100：持续不规则才升高，
  /// 单帧离群只占一个样本（用最大偏差时，健康的 165Hz 也会被一帧断档顶到上百）。
  function jitterOf(values, minSamples = 20) {
    if (values.length < minSamples) return null;
    let sum = 0;
    for (const d of values) sum += d;
    const mean = sum / values.length;
    if (mean <= 0) return 0;
    let dev = 0;
    for (const d of values) dev += Math.abs(d - mean);
    return Math.round((dev / values.length / mean) * 1000) / 10;
  }

  /// 间隔超过中位数 1.5 倍的帧占比（%）：偶发断档的直观计数。
  function spikeRate(values, minSamples = 20) {
    if (values.length < minSamples) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1];
    if (median <= 0) return 0;
    let spikes = 0;
    for (const v of values) if (v > median * 1.5) spikes += 1;
    return Math.round((spikes / values.length) * 1000) / 10;
  }

  function recordDrawnFrame() {
    ctx.drawFrames += 1;
  }

  /// 出帧节拍按每次 tick 统计。只记「画了弹幕的帧」会把空帧跨过去，
  /// 下一次记录变成两三倍间隔，制造并不存在的断档。
  function recordSubmitGap(started) {
    if (ctx.lastSubmitAt > 0) {
      const gap = started - ctx.lastSubmitAt;
      // 超过 100ms 是停帧后的重新起帧，不是出帧抖动。
      if (gap > 0 && gap < 100) {
        ctx.submitGaps.push({ at: started, gap });
        while (ctx.submitGaps.length && started - ctx.submitGaps[0].at > SUBMIT_WINDOW_MS) ctx.submitGaps.shift();
      }
    }
    ctx.lastSubmitAt = started;
  }

  /// 出帧率按墙钟统计：平滑时钟在欠账追赶时会拉长窗口，导致读数偏低。
  function updateDrawFps() {
    const wallNow = performance.now();
    if (!ctx.fpsWindow) ctx.fpsWindow = wallNow;
    if (wallNow - ctx.fpsWindow >= 1000) {
      ctx.drawFps = Math.round((ctx.drawFrames * 1000) / (wallNow - ctx.fpsWindow));
      ctx.drawFrames = 0;
      ctx.fpsWindow = wallNow;
    }
  }

  function stats() {
    const gaps = ctx.submitGaps.map((sample) => sample.gap);
    return {
      sent: ctx.scheduler.sent,
      active: ctx.scheduler.items.length + ctx.scheduler.fixed.length,
      queued: ctx.scheduler.pending.length,
      dropped: ctx.scheduler.dropped,
      cached: ctx.tex.size,
      tick: Math.round(ctx.lastTickMs * 10) / 10,
      // GPU 合成耗时：null 表示后端不支持时间戳查询，不是 0。
      gpuMs: ctx.backend.state?.gpuMs ?? null,
      canvasWidth: ctx.backend.state?.deviceWidth || 0,
      canvasHeight: ctx.backend.state?.deviceHeight || 0,
      dpr: ctx.backend.state?.dpr || 1,
      texDpr: ctx.texDpr,
      canvasScale: ctx.backend.state?.dpr && ctx.texDpr ? ctx.canvasDpr / ctx.texDpr : 1,
      drawFps: ctx.drawFps,
      submitJitter: jitterOf(gaps),
      submitSpikes: spikeRate(gaps),
      latency: ctx.scheduler.latencyStats(),
      dropRate: ctx.scheduler.recentDropRate(),
      congestionWindowMs: ctx.scheduler.congestionWindowMs,
    };
  }

  return { recordDrawnFrame, recordSubmitGap, updateDrawFps, stats };
}
