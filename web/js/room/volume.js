// 音量是一个 -1 ~ 1 的数：正数为音量，0 与负数为静音，负号保留静音前的幅度。
// 所有直播间共用一份，只存本机，不进同步包。落盘取绝对值：静音键的静音不进下一间，
// 音量归零的静音保留。
import { icon } from '../ui/icons.js';

const VOLUME_KEY = 'simple-live.volume.v1';
// 0.10.2 及以前按直播间记录音量，键里存的是「房间 → 音量」的映射。这一份已不再读取。
const LEGACY_VOLUME_KEY = 'simple-live.room-volume.v1';
const DEFAULT_VOLUME = 0.8;
/// 拖动滑条与手势调音一次会连发多次，合并成一次写入。
const SAVE_DELAY = 400;

/// 读记住的音量；没有记录或记录非法时返回 null。
/// 存的是绝对值，读到负数（手工改过）也按绝对值处理；0 表示音量归零的静音。
function readVolume() {
  const raw = localStorage.getItem(VOLUME_KEY);
  if (!raw) {
    if (raw !== null) {
      try {
        localStorage.removeItem(VOLUME_KEY);
      } catch {
        // 存储被禁用时忽略。
      }
    }
    return null;
  }
  const value = Math.abs(Number(raw));
  if (Number.isFinite(value)) return Math.min(1, value);
  try {
    localStorage.removeItem(VOLUME_KEY);
  } catch {
    // 存储被禁用时忽略。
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

/// 只存绝对值：负号只在本次会话内表示静音，音量归零的静音照样落盘。
function writeVolume(level) {
  if (!Number.isFinite(level) || level < 0) return;
  try {
    localStorage.setItem(VOLUME_KEY, String(level));
  } catch {
    // 存储写满时放弃这一次，音量照常按内存里的值走。
  }
}

/// 控制条上的音量控件：静音键、图标、滑条浮层。控制条初始化时要用到这些函数，先于 initVolume 注册。
export function registerVolume(S) {
  /// 有音量时直接取负，负值时取正；音量为 0 时回到上次的幅度。
  function toggleMute(tip = false) {
    const current = S.session.volume;
    S.setVolume(current !== 0 ? -current : S.session.lastVolume || 0.8, { hud: tip });
  }
  function updateVolumeIcon() {
    const muted = S.session.volume <= 0;
    S.$('ctrl-volume').innerHTML = icon(muted ? 'mute' : 'volume', 21);
    S.$('ctrl-volume').title = muted ? '取消静音' : '静音';
    // 静音时滑条停在静音前的幅度，拖一下就恢复声音。
    S.volumeRange.value = String(Math.round(S.volumeLevel() * 100));
  }
  function setVolumePop(open) {
    S.volumeWrap.classList.toggle('is-open', Boolean(open));
    S.$('ctrl-volume').classList.toggle('active', Boolean(open));
  }
  function onVolumeOutside(event) {
    if (!S.volumeWrap.classList.contains('is-open')) return;
    if (S.volumeWrap.contains(event.target)) return;
    setVolumePop(false);
  }
  Object.assign(S, { toggleMute, updateVolumeIcon, setVolumePop, onVolumeOutside });
}

/// 恢复音量，并定义音量的唯一写入口。
export function initVolume(S) {
  dropLegacyVolume();
  const saved = readVolume() ?? DEFAULT_VOLUME;
  // 进房取绝对值：静音键留下的负号不带到这一间；音量归零的静音保持静音。
  S.session.volume = saved;
  S.session.lastVolume = saved > 0 ? saved : DEFAULT_VOLUME;
  S.session.volumeTimer = 0;
  S.video.volume = saved;
  S.video.muted = saved <= 0;

  /// 当前幅度，与是否静音无关。
  S.volumeLevel = () => Math.abs(S.session.volume);
  S.isMuted = () => S.session.volume <= 0;

  function scheduleWrite(level) {
    clearTimeout(S.session.volumeTimer);
    S.session.volumeTimer = setTimeout(() => {
      S.session.volumeTimer = 0;
      writeVolume(level);
    }, SAVE_DELAY);
  }

  /// 音量唯一的写入口。value 带符号：正数有声，0 与负数静音，负号保留幅度。
  S.setVolume = (value, { hud = false } = {}) => {
    const number = Number(value);
    const level = Math.min(1, Math.abs(Number.isFinite(number) ? number : 0));
    const muted = !(number > 0);
    S.session.volume = muted ? -level : level;
    S.video.volume = level;
    S.video.muted = muted;
    if (level > 0) S.session.lastVolume = level;
    S.updateVolumeIcon?.();
    if (hud) S.showHud(muted ? '静音' : `音量 ${Math.round(level * 100)}%`);
    scheduleWrite(level);
  };

  /// 退出直播间时补上还没落盘的那一次改动。
  S.flushVolume = () => {
    clearTimeout(S.session.volumeTimer);
    S.session.volumeTimer = 0;
    writeVolume(S.volumeLevel());
  };

  // 应用切到后台、关闭窗口或离开页面时不一定走 result()，这里也补写一次。
  S.onVolumeHide = () => {
    if (document.visibilityState === 'hidden') S.flushVolume();
  };
  S.onVolumePageHide = () => S.flushVolume();
  document.addEventListener('visibilitychange', S.onVolumeHide);
  window.addEventListener('pagehide', S.onVolumePageHide);
}
