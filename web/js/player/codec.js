// 播放器编解码能力：mpegts.js 走 MSE，只有 WebView 的 MSE 能解 HEVC (hvc1) 时才向平台要 H.265。
let hevcCache;

export function supportsHevc() {
  if (hevcCache !== undefined) return hevcCache;
  hevcCache = false;
  if (typeof MediaSource === 'undefined') return hevcCache;
  try {
    hevcCache =
      MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"');
  } catch {
    hevcCache = false;
  }
  return hevcCache;
}
