// 播放音量只有一份：所有直播间共用，只存本机，不进同步包。
// 不存静音状态，静音属于临时操作。
const VOLUME_KEY = 'simple-live.volume.v1';
// 0.10.2 及以前按直播间记录音量，键里存的是「房间 → 音量」的映射。这一份已不再读取。
const LEGACY_VOLUME_KEY = 'simple-live.room-volume.v1';
/// 拖动滑条与手势调音一次会连发多个 volumechange，合并成一次写入。
const SAVE_DELAY = 400;

/// 读记住的音量；没有记录或记录非法时返回 null。
function readVolume() {
  const value = Number(localStorage.getItem(VOLUME_KEY));
  return Number.isFinite(value) && value > 0 ? Math.min(1, value) : null;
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
    // 静音不落盘：滑条拖到 0 与点静音都会静音，存 0 会让下次进来没有声音。
    if (S.video.muted) return;
    clearTimeout(S.session.volumeTimer);
    S.session.volumeTimer = setTimeout(() => {
      S.session.volumeTimer = 0;
      writeVolume(S.video.volume);
    }, SAVE_DELAY);
  };
  S.video.addEventListener('volumechange', S.onVolumeChange);

  /// 退出直播间时补上还没落盘的那一次改动。
  S.flushVolume = () => {
    clearTimeout(S.session.volumeTimer);
    S.session.volumeTimer = 0;
    if (!S.video.muted && S.video.volume > 0) writeVolume(S.video.volume);
  };

  // 应用切到后台或被关闭时不一定走 result()，这里也补写一次。
  S.onVolumeHide = () => {
    if (document.visibilityState === 'hidden') S.flushVolume();
  };
  document.addEventListener('visibilitychange', S.onVolumeHide);
}
