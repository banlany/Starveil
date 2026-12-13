// 延迟与丢弃统计：入队到上屏的耗时分布、最近时间窗的丢弃率。
// 样本带墙钟时间，查询时按最近 5 秒裁剪，累计值不参与判级。

/// 拥塞统计的时间窗（毫秒）。丢弃率与延迟只看最近 5 秒，累计值会被开播初期的丢失长期污染，
/// 按条数取窗口又会让低弹幕量的房间样本隔很久才换血。
const CONGESTION_WINDOW_MS = 5000;

export function createStats() {
  // 入队到上屏的耗时样本（毫秒）。延迟分布比「丢弃了多少条」更能反映弹幕流有没有跟上。
  // 每个样本带墙钟时间，查询时按最近 CONGESTION_WINDOW_MS 裁剪。
  const latencies = [];
  // 最近时间窗内的上屏结果：true 成功、false 丢弃。
  const outcomes = [];

  /// 写入带时间戳的样本。curated：样本按时间递增，超期的从头部移走。
  function record(list, entry) {
    const now = performance.now();
    list.push({ at: now, value: entry });
    while (list.length && now - list[0].at > CONGESTION_WINDOW_MS) list.shift();
  }

  function recordLatency(ms) {
    record(latencies, ms);
  }

  function recordOutcome(ok) {
    record(outcomes, ok);
  }

  /// 剔除已过期的样本，避免长时间无弹幕时旧数据一直占着窗口。
  function pruneSamples(list) {
    const now = performance.now();
    while (list.length && now - list[0].at > CONGESTION_WINDOW_MS) list.shift();
  }

  /// 最近时间窗的上屏延迟分布。排序只在查询时做，样本数组保持插入顺序。
  function latencyStats() {
    pruneSamples(latencies);
    if (!latencies.length) return { p50: 0, p95: 0, max: 0, samples: 0 };
    const sorted = latencies.map((entry) => entry.value).sort((a, b) => a - b);
    const at = (q) => Math.round(sorted[Math.floor(q * (sorted.length - 1))]);
    return { p50: at(0.5), p95: at(0.95), max: at(1), samples: sorted.length };
  }

  /// 最近时间窗的丢弃率。无样本时返回 0，不拿历史数据下结论。
  function recentDropRate() {
    pruneSamples(outcomes);
    if (!outcomes.length) return 0;
    let dropped = 0;
    for (const entry of outcomes) if (!entry.value) dropped += 1;
    return dropped / outcomes.length;
  }

  return { recordLatency, recordOutcome, latencyStats, recentDropRate, congestionWindowMs: CONGESTION_WINDOW_MS };
}
