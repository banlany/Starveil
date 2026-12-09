// 播放音量只有一份：所有直播间共用，只存本机，不进同步包。
// 不存静音状态，静音属于临时操作。
const VOLUME_KEY = 'simple-live.volume.v1';
// 0.10.2 及以前按直播间记录音量，键里存的是「房间 → 音量」的映射。这一份已不再读取。
const LEGACY_VOLUME_KEY = 'simple-live.room-volume.v1';
/// 拖动滑条与手势调音一次会连发多个 volumechange，合并成一次写入。
const SAVE_DELAY = 400;

/// 读记住的音量；没有记录、记录非法或为 0 时返回 null。
/// 0 是旧版把静音当音量存下来的值，读到就删掉，否则之后每次都按 0 处理。
function readVolume() {
  const raw = localStorage.getItem(VOLUME_KEY);
  const value = Number(raw);
  if (Number.isFinite(value) && value > 0) return Math.min(1, value);
  if (raw !== null) {
    try {
      localStorage.removeItem(VOLUME_KEY);
    } catch {
      // 存储被禁用时忽略。
    }
  }
  return null;
}

/// 清掉按直播间记录音量的旧数据。
function dropLegacyVolume() {
  try {
    localStorage.removeItem(LEGACY_VOLUME_KEY);
  } catch {
    // 存储被禁用时忽略。
  }
}

function writeVolume(volume) {
  // 0 是静音，不落盘：存 0 之后每次进房间都按 0 读，音量再也恢复不了。
  if (!(volume > 0)) return;
  try {
    localStorage.setItem(VOLUME_KEY, String(volume));
  } catch {
    // 存储写满时放弃这一次，音量照常按内存里的值走。
  }
}

/// 恢复音量，并在音量变化后落盘。
export function initVolume(S) {
  dropLegacyVolume();
  S.video.volume = readVolume() ?? 0.8;
  S.session.lastVolume = S.video.volume || 0.8;
  S.session.volumeTimer = 0;

  S.onVolumeChange = () => {
    clearTimeout(S.session.volumeTimer);
    S.session.volumeTimer = setTimeout(() => {
      S.session.volumeTimer = 0;
      // 滑条拖到 0 时 volumechange 先于 muted 赋值触发，回调里要再确认一次。
      if (S.video.muted) return;
      writeVolume(S.video.volume);
    }, SAVE_DELAY);
  };
  S.video.addEventListener('volumechange', S.onVolumeChange);

  /// 退出直播间时补上还没落盘的那一次改动。
  S.flushVolume = () => {
    clearTimeout(S.session.volumeTimer);
    S.session.volumeTimer = 0;
    if (!S.video.muted) writeVolume(S.video.volume);
  };

  // 应用切到后台、关闭窗口或离开页面时不一定走 result()，这里也补写一次。
  S.onVolumeHide = () => {
    if (document.visibilityState === 'hidden') S.flushVolume();
  };
  S.onVolumePageHide = () => S.flushVolume();
  document.addEventListener('visibilitychange', S.onVolumeHide);
  window.addEventListener('pagehide', S.onVolumePageHide);
}
