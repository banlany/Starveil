// 页面隐藏时停掉纯界面定时器，回到前台按原间隔恢复。
import { REFRESH_INFO_INTERVAL } from '../config.js';

export function registerTimers(S) {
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
  Object.assign(S, { pauseUiTimers, resumeUiTimers });
}
