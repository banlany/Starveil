// 播放缓冲参数：FLV（mpegts.js）与 HLS（hls.js）的固定值，房间页与同屏页共用。
// 标准档：留 0.5MB 左右的初始缓冲，不主动追帧，网络一般时最稳。
const FLV_BUFFER = {
  enableStashBuffer: true,
  stashInitialSize: 512,
  liveBufferLatencyChasing: false,
  autoCleanupMaxBackwardDuration: 45,
  autoCleanupMinBackwardDuration: 20,
};

const HLS_BUFFER = { liveSyncDurationCount: 3, liveMaxLatencyDurationCount: 6, maxBufferLength: 15 };

/// `mpegts.js` 的缓冲参数。
/// `allowChase = false` 用于「延迟播放」：关掉追帧，避免吃掉用户设定的延迟。
export function flvBufferOptions(allowChase = true) {
  const options = { ...FLV_BUFFER };
  if (!allowChase) {
    options.liveBufferLatencyChasing = false;
    options.enableStashBuffer = true;
    options.stashInitialSize = Math.max(1024, Number(options.stashInitialSize) || 0);
  }
  return options;
}

/// `hls.js` 的缓冲参数（`liveSyncDuration*` 由调用方按「延迟播放」再覆盖）。
export function hlsBufferOptions() {
  return { ...HLS_BUFFER };
}
