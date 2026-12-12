// 全屏、剧场模式、转屏与画中画。
import { api } from '../../data/api/index.js';
import { state } from '../../data/store/index.js';
import { icon } from '../../ui/icons.js';
import { toast } from '../../ui/components.js';
import { IS_MOBILE } from '../../core/platform.js';
import { currentMotion, motionDelay } from '../../core/motion.js';

export function registerScreen(S) {
  function isPlayerFullscreen() {
    return Boolean(document.fullscreenElement) || S.page.classList.contains('is-theater');
  }
  function exitPlayerFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (S.page.classList.contains('is-theater')) setTheater(false);
  }
  function setTheater(active) {
    const setting = state.settings.appearance?.orientation || 'auto';
    const gravityRotation = state.settings.appearance?.gravityRotation !== false;
    const lockedMode = setting === 'portrait' ? 'portrait' : 'landscape';
    const target = active ? (gravityRotation ? 'sensor_landscape' : lockedMode) : setting;
    const apply = () => {
      S.page.classList.toggle('is-theater', active);
      document.documentElement.classList.toggle('is-theater', active);
      S.$('ctrl-fullscreen').innerHTML = icon(active ? 'fullscreenExit' : 'fullscreen', 21);
      // 全屏时顶部返回按钮表示「退全屏」，标题一并改。
      const back = S.$('room-back');
      back.title = active ? '退出全屏' : '返回';
      api.setImmersive(active).catch(() => {});
      api.setScreenOrientation(target).catch(() => {});
      S.page.classList.remove('ui-idle');
      S.wake();
      // 进出全屏都会改可用空间（全屏时 stage 由 CSS 拉满，不再用这里的像素高度）。
      requestAnimationFrame(S.relayoutPlayer);
    };
    // 进全屏要跟着转屏：整页先淡出，等方向真的变过去再淡回，盖住系统换窗口的空档。
    // 退全屏时画面本身要缩回原位，再叠一层淡出只是拖时间，直接切。
    // 方向不变时跳过转场。
    const portraitNow = S.portraitQuery.matches;
    const wantPortrait = !active ? target !== 'landscape' : target === 'portrait';
    rotateTransition(active && wantPortrait !== portraitNow, wantPortrait ? 'portrait' : 'landscape', apply);
  }
  function rotateTransition(willRotate, direction, apply) {
    const html = document.documentElement;
    if (!willRotate || currentMotion() === 'off') {
      apply();
      return;
    }
    const before = S.portraitQuery.matches;
    html.dataset.rotateTo = direction;
    html.classList.add('is-rotating');
    let done = false;
    const reveal = () => {
      if (done) return;
      done = true;
      S.portraitQuery.removeEventListener('change', onFlip);
      html.classList.remove('is-rotating');
      delete html.dataset.rotateTo;
    };
    // 新布局落位后再淡回，一帧之内 WebView 还在按旧尺寸排版。
    const onFlip = () => requestAnimationFrame(() => requestAnimationFrame(reveal));
    setTimeout(() => {
      // 先挂监听再切方向：媒体查询可能在 apply 的同一帧就翻过去。
      S.portraitQuery.addEventListener('change', onFlip);
      apply();
      if (S.portraitQuery.matches !== before) onFlip();
      // 方向到头来没变（个别机型转屏被系统拦下）：别一直暗着。
      setTimeout(reveal, 700);
    }, motionDelay(140));
  }
  function isStageControl(target) {
    return Boolean(target?.closest?.(S.STAGE_NO_DBLCLICK));
  }
  async function toggleFullscreen() {
    if (IS_MOBILE) {
      setTheater(!S.page.classList.contains('is-theater'));
      return;
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        // 只让直播间全屏，避免把左侧导航/顶栏也带进全屏。
        try {
          await S.page.requestFullscreen();
        } catch {
          await document.documentElement.requestFullscreen();
        }
      }
    } catch (error) {
      toast(`全屏失败：${error}`);
    }
    // 进出全屏都唤出控制条，退出时清掉全屏期间的隐藏状态。
    S.page.classList.remove('ui-idle');
    S.wake();
  }
  async function togglePip() {
    if (IS_MOBILE) {
      // Android 使用 Activity 级 PiP。
      try {
        const entered = await api.enterPictureInPicture();
        if (entered) {
          setPipMode(true);
          // 小窗里视频要接着放：系统暂停过一次的话这里补一次 play。
          S.video.play().catch(() => {});
          if (S.page.classList.contains('is-dual')) S.videoB.play().catch(() => {});
          toast('已进入小窗，返回键可退出', 'info', 3000);
        } else {
          toast('当前系统不支持小窗播放（需要 Android 8.0 及以上）');
        }
      } catch (error) {
        toast(`小窗播放失败：${error}`);
      }
      return;
    }
    // 只播放音频时没有视频轨，小窗里会是一片黑。
    if (S.page.classList.contains('is-audio-only')) {
      toast('只播放音频时没有画面，小窗里也是黑的');
      return;
    }
    // 小窗显示当前铺满的主画面。
    const pipVideo = S.page.classList.contains('is-dual')
      ? (S.session.dualFlip ? S.video : S.videoB)
      : S.video;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await pipVideo.requestPictureInPicture();
      }
    } catch {
      toast('当前画面不支持画中画');
    }
  }
  function setPipMode(active) {
    document.documentElement.classList.toggle('is-pip', active);
    S.page.classList.toggle('is-pip', active);
    clearInterval(S.session.pipWatch);
    S.session.pipWatch = 0;
    if (!active) return;
    S.session.pipWatch = setInterval(async () => {
      if (S.session.destroyed) {
        clearInterval(S.session.pipWatch);
        S.session.pipWatch = 0;
        return;
      }
      try {
        const stillPip = await api.inPictureInPicture();
        if (!stillPip) setPipMode(false);
      } catch {
        /* 查询失败就保持现状，下一轮再试 */
      }
    }, 1000);
  }
  Object.assign(S, {
    isPlayerFullscreen, exitPlayerFullscreen, setTheater, rotateTransition,
    isStageControl, toggleFullscreen, togglePip, setPipMode,
  });
  /// 双击切全屏要跳过的区域：控制条、顶栏、错误卡、SC 卡与小窗。
  S.STAGE_NO_DBLCLICK = [
    '.player-controls',
    '.room-topbar',
    '.stage-hint',
    '.sc-float-card',
    '.pip-close',
    '.audio-only-badge',
    '.is-pip',
    'button',
    'input',
    'textarea',
    'select',
    'a',
  ].join(', ');
}
