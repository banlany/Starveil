// 全屏、剧场模式、转屏与画中画。
import { api } from '../../data/api/index.js';
import { state } from '../../data/store/index.js';
import { icon } from '../../ui/icons.js';
import { showToast } from '../../ui/components/index.js';
import { IS_MOBILE } from '../../core/platform.js';
import { currentMotion, motionDelay } from '../../core/motion.js';

// 桌面全屏的元素：不是房间页而是页面容器，切换直播间时它不离开文档，全屏因此不中断。
const view = document.getElementById('view');

// 换房时的剧场模式意图。剧场模式是页面上的类，旧页一走就没了，
// 新页挂上后按这份意图重新进入。
let carriedTheater = false;

export function registerScreen(S) {
  function isPlayerFullscreen() {
    return Boolean(document.fullscreenElement) || S.page.classList.contains('is-theater');
  }
  /// 记下剧场模式，交给下一个房间；只在下一个页面仍是直播间时调用。
  function carryPlayerScreen() {
    carriedTheater = S.page.classList.contains('is-theater');
  }
  /// 真正离开直播间：退全屏，还原沉浸与屏幕方向。
  function dropPlayerScreen() {
    carriedTheater = false;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (document.documentElement.classList.contains('is-theater')) {
      document.documentElement.classList.remove('is-theater');
      api.setImmersive(false).catch(() => {});
      api.setScreenOrientation(state.settings.appearance?.orientation || 'auto').catch(() => {});
    }
  }
  /// 新房间已在全屏里时接上标记。返回是否已经全屏，是则调用方不再按「自动全屏」设置切一次。
  function resumePlayerScreen() {
    const theater = carriedTheater;
    carriedTheater = false;
    if (S.session.destroyed) return false;
    if (theater) {
      S.setTheater(true);
      return true;
    }
    if (!document.fullscreenElement) return false;
    S.page.classList.add('is-fullscreen');
    S.$('ctrl-fullscreen').innerHTML = icon('fullscreenExit', 21);
    S.$('room-back').title = '退出全屏';
    return true;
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
    let lateTimer = 0;
    const reveal = () => {
      if (done) return;
      done = true;
      clearTimeout(lateTimer);
      S.portraitQuery.removeEventListener('change', onFlip);
      html.classList.remove('is-rotating');
      delete html.dataset.rotateTo;
    };
    // 新布局落位后再淡回，一帧之内 WebView 还在按旧尺寸排版。
    const onFlip = () => requestAnimationFrame(() => requestAnimationFrame(reveal));
    setTimeout(() => {
      // 延迟期间已离开直播间：只收掉转场遮罩，不再切方向或调系统接口。
      if (S.session.destroyed) {
        reveal();
        return;
      }
      // 先挂监听再切方向：媒体查询可能在 apply 的同一帧就翻过去。
      S.portraitQuery.addEventListener('change', onFlip);
      apply();
      if (S.portraitQuery.matches !== before) onFlip();
      // 方向到头来没变（个别机型转屏被系统拦下）：别一直暗着。
      lateTimer = setTimeout(reveal, 700);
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
        // 全屏元素用 #view：只让页面区全屏，导航与顶栏不带进去；切换直播间时它不离开文档，
        // 全屏因此不会中断。
        try {
          await view.requestFullscreen();
        } catch {
          await document.documentElement.requestFullscreen();
        }
      }
    } catch (error) {
      showToast(`全屏失败：${error}`);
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
        } else {
          showToast('当前系统不支持小窗播放（需要 Android 8.0 及以上）');
        }
      } catch (error) {
        showToast(`小窗播放失败：${error}`);
      }
      return;
    }
    // 只播放音频时没有视频轨，小窗里会是一片黑。
    if (S.page.classList.contains('is-audio-only')) {
      showToast('只播放音频时没有画面，小窗里也是黑的');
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
      showToast('当前画面不支持画中画');
    }
  }
  function setPipMode(active) {
    document.documentElement.classList.toggle('is-pip', active);
    S.page.classList.toggle('is-pip', active);
    clearInterval(S.session.pipWatch);
    S.session.pipWatch = 0;
    if (!active) {
      // 退出小窗时控制条重新可见，按恢复后的宽度重排一次。
      requestAnimationFrame(() => S.relayoutPlayer?.());
      return;
    }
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
    carryPlayerScreen, dropPlayerScreen, resumePlayerScreen,
  });
  /// 双击切全屏要跳过的区域：控制条、顶栏、错误卡、SC 卡与小窗。
  S.STAGE_NO_DBLCLICK = [
    '.player-controls',
    '.room-topbar',
    '.stage-hint',
    '.superchat-float-card',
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
