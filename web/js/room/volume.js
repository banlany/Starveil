// 按直播间记音量：只存本机，不进同步包。
// 键形如 douyu:6657，值为 0–1 的音量；不存静音状态，静音属于临时操作。
const VOLUME_KEY = 'simple-live.room-volume.v1';
/// 最多记多少个直播间，超出后按最近使用淘汰。
const MAX_ROOMS = 300;
/// 拖动滑条与手势调音一次会连发多个 volumechange，合并成一次写入。
const SAVE_DELAY = 400;

function readAll() {
  try {
    const data = JSON.parse(localStorage.getItem(VOLUME_KEY) || '{}');
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

/// 写入并把这个房间排到最近使用：删除后重新赋值，键序即为最后一次使用顺序。
function write(key, volume) {
  const all = readAll();
  delete all[key];
  all[key] = volume;
  const keys = Object.keys(all);
  const stale = keys.length - MAX_ROOMS;
  for (let i = 0; i < stale; i += 1) delete all[keys[i]];
  try {
    localStorage.setItem(VOLUME_KEY, JSON.stringify(all));
  } catch {
    // 存储写满时放弃这一次，音量照常按内存里的值走。
  }
}

/// 读这个房间记住的音量；没有记录或记录非法时返回 null。
export function loadRoomVolume(platform, roomId) {
  const value = Number(readAll()[`${platform}:${roomId}`]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(1, value);
}

/// 恢复本房间的音量，并在音量变化后落盘。
export function initRoomVolume(S) {
  const key = `${S.session.platform}:${S.session.roomId}`;
  const saved = loadRoomVolume(S.session.platform, S.session.roomId);
  S.video.volume = saved ?? 0.8;
  S.session.lastVolume = S.video.volume || 0.8;
  S.session.volumeTimer = 0;

  S.onVolumeChange = () => {
    // 静音不落盘：滑条拖到 0 与点静音都会静音，存 0 会让下次进来没有声音。
    if (S.video.muted) return;
    clearTimeout(S.session.volumeTimer);
    S.session.volumeTimer = setTimeout(() => {
      S.session.volumeTimer = 0;
      write(key, S.video.volume);
    }, SAVE_DELAY);
  };
  S.video.addEventListener('volumechange', S.onVolumeChange);

  /// 退出直播间时补上还没落盘的那一次改动。
  S.flushRoomVolume = () => {
    clearTimeout(S.session.volumeTimer);
    S.session.volumeTimer = 0;
    if (!S.video.muted && S.video.volume > 0) write(key, S.video.volume);
  };
}
