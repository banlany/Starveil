// 观看时长：只累计真正播放的时间，暂存值由心跳写入本地统计。
import { addWatchTime } from '../../data/store/index.js';

export function registerWatch(S) {
  function startWatchClock() {
    if (S.session.destroyed || S.session.watchSince) return;
    S.session.watchSince = Date.now();
  }
  function flushWatch() {
    if (S.session.watchPending < 1000) return;
    const value = S.session.watchPending;
    S.session.watchPending = 0;
    addWatchTime(S.session.platform, S.session.roomId, value);
  }
  function stopWatchClock() {
    if (S.session.watchSince) {
      const delta = Date.now() - S.session.watchSince;
      S.session.watchSince = 0;
      if (delta > 0) S.session.watchPending += delta;
    }
    flushWatch();
  }
  function tickWatchClock() {
    if (S.session.watchSince) {
      const now = Date.now();
      S.session.watchPending += now - S.session.watchSince;
      S.session.watchSince = now;
    }
    flushWatch();
  }
  Object.assign(S, { startWatchClock, flushWatch, stopWatchClock, tickWatchClock });
}

export function initWatch(S) {
  S.session.watchTimer = setInterval(S.tickWatchClock, 30000);
  // 关窗/切页时同步补一次，靠 pagehide 而不是 beforeunload（后者在 WebView2 里不保证触发）。
  S.flushWatchOnHide = () => S.stopWatchClock();
  window.addEventListener('pagehide', S.flushWatchOnHide);
}
