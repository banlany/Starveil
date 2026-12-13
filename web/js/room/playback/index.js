// 播放编排：注册线路、观看时长、计时器与全屏，再绑视频事件。
import { buttonHtml } from '../../ui/components/index.js';
import { state } from '../../data/store/index.js';
import { REFRESH_INFO_INTERVAL } from '../config.js';
import { registerStream } from './stream.js';
import { registerWatch, initWatch } from './watch.js';
import { registerScreen } from './screen.js';

export function registerPlayback(S) {
  registerStream(S);
  registerWatch(S);
  registerScreen(S);

  /// 切到后台时停掉纯界面定时器，回到前台按原间隔恢复。
  /// 只碰「只刷新界面」的计时器：缓冲、线路与延迟的计时器由各自的模块管。
  function pauseUiTimers() {
    for (const name of ['clockTimer', 'scSweep', 'infoTimer', 'watchTimer']) {
      if (!S.session[name]) continue;
      clearInterval(S.session[name]);
      S.session[name] = 0;
    }
  }
  function resumeUiTimers() {
    if (S.session.destroyed) return;
    if (!S.session.clockTimer) {
      S.updateClock();
      S.session.clockTimer = setInterval(S.updateClock, 1000);
    }
    if (!S.session.scSweep) S.session.scSweep = setInterval(S.purgeExpiredSc, 1000);
    if (!S.session.infoTimer) S.session.infoTimer = setInterval(S.refreshRoomInfo, REFRESH_INFO_INTERVAL);
    if (!S.session.watchTimer) S.session.watchTimer = setInterval(S.tickWatchClock, 30000);
  }

  /// 暂停态只由 is-paused 类表达：暂停时盖住中间的播放三角。
  function updatePlayIcon() {
    S.page.classList.toggle('is-paused', S.video.paused);
  }
  Object.assign(S, { pauseUiTimers, resumeUiTimers, updatePlayIcon });
}

export function initPlayback(S) {
  initWatch(S);

  /// 切到后台：按设置决定停不停播、收不收弹幕；回到前台按原状态恢复。
  S.onVisibilityChange = () => {
    if (document.hidden) {
      S.stopWatchClock();
      S.pauseUiTimers();
      if (!state.settings.live.allowBackground && !S.video.paused) {
        S.session.pausedByHidden = true;
        S.video.pause();
      }
      if (state.settings.live.hideDanmakuOnMinimize && S.session.danmakuEnabled) {
        S.session.danmakuHidden = true;
        S.danmaku?.setEnabled(false);
      }
      return;
    }
    S.resumeUiTimers();
    if (S.session.pausedByHidden) {
      S.session.pausedByHidden = false;
      S.video.play().catch(() => {});
    }
    if (S.session.danmakuHidden) {
      S.session.danmakuHidden = false;
      S.danmaku?.setEnabled(S.session.danmakuEnabled);
    }
    if (!S.video.paused) S.startWatchClock();
  };
  document.addEventListener('visibilitychange', S.onVisibilityChange);

  S.video.addEventListener('playing', () => {
    S.setHint(null);
    S.updatePlayIcon();
    // 重新出画后重排空闲定时器。
    S.wake();
    S.session.failed = false;
    // 出画即本轮重连成功，计数清零。
    S.session.errorRetries = 0;
    S.session.reconnecting = false;
    S.session.playStartedAt = Date.now();
    S.session.lastProgressTime = S.video.currentTime;
    S.session.lastProgressAt = Date.now();
    // 首帧后按真实比例调整舞台高度。
    S.relayoutPlayer();
    // 真正出画了才开始计观看时长。
    S.startWatchClock();
  });
  S.video.addEventListener('ended', () => {
    if (S.session.destroyed) return;
    // 流断了就不该继续累计时长，重连上会由 playing 重新开始计时。
    S.stopWatchClock();
    // 失效分片自动重取一次。
    if (S.scheduleReconnect()) {
      S.setHint({ spinner: true, text: '直播流意外结束，正在重新连接…' });
      return;
    }
    S.setHint({
      text: '直播流已结束，可以刷新看看，或者换一条线路。',
      actions: `${buttonHtml({ label: '刷新', variant: 'primary', id: 'hint-retry' })}`,
    });
    S.bindHintActions();
  });
  S.video.addEventListener('pause', () => {
    S.updatePlayIcon();
    S.page.classList.remove('ui-idle');
    S.stopWatchClock();
  });
  S.video.addEventListener('error', () => {
    if (S.session.destroyed) return;
    S.stopWatchClock();
    S.setHint({ text: '视频播放出错，请尝试刷新或换线', actions: `${buttonHtml({ label: '刷新', id: 'hint-retry' })}` });
    S.bindHintActions();
  });
  // 直播不提供暂停：单击唤出控制条，双击切全屏。双击挂在舞台上以覆盖所有画面元素。
  S.video.addEventListener('click', S.wake);
  // 拦掉双击的默认动作（选中文字），控件上不生效。
  S.stage.addEventListener('mousedown', (event) => {
    if (event.detail > 1 && !S.isStageControl(event.target)) event.preventDefault();
  });
  S.stage.addEventListener('dblclick', (event) => {
    if (S.isStageControl(event.target)) return;
    S.toggleFullscreen();
  });
}
