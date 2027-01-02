// 直播间入口：加载、断流重连、键盘与退出清理。
import { api, normalizePlatform } from '../data/api/index.js';
import { icon } from '../ui/icons.js';
import { loadLogin, recordHistory, state, touchFollowVisit, updateFollow } from '../data/store/index.js';
import { buttonHtml, showToast } from '../ui/components/index.js';
import * as cfg from './config.js';
import { initVolume } from './volume.js';
import { attachVolumeBoost, detachVolumeBoost } from '../player/volume-boost.js';
const { QUALITY_KEY, REFRESH_INFO_INTERVAL } = cfg;

export function registerBoot(S) {
  async function boot() {
    if (!S.session.scSweep) S.session.scSweep = setInterval(S.purgeExpiredSc, 1000);
    S.video.addEventListener('timeupdate', S.purgeExpiredSc);
    // 恢复上次记住的聊天栏宽度，并挂上拖拽手柄。
    S.restoreChatWidth();
    S.setupChatResizer();
    // 拿不到开播时间时，用“本次进入房间的时间”算已观看时长，至少不是一片空白。
    S.session.playStartedAt = Date.now();
    S.initDanmaku();
    S.setHint({ spinner: true, text: '正在读取直播间…' });
    S.applyDanmakuStyle();
    S.setDanmakuEnabled(S.session.danmakuEnabled);
    S.setQualityLabel();
    // 定时刷新直播间数据。
    if (!S.session.infoTimer) S.session.infoTimer = setInterval(S.refreshRoomInfo, REFRESH_INFO_INTERVAL);
    try {
      const payload = await api.openRoom(S.platform, S.roomId);
      if (S.session.destroyed) return;
      S.session.key = payload.key;
      S.session.detail = payload.detail;
      S.session.qualities = payload.qualities || [];
      S.session.streams = payload.streams || [];
      const detailPlatform = normalizePlatform(payload.detail.platform || S.platform);
      S.session.platform = detailPlatform;
      // 斗鱼靓号等别名进房后以平台返回的真实房间号为准，关注、历史与统计共用同一个键。
      const resolvedId = String(payload.detail.room_id || '');
      if (resolvedId && resolvedId !== S.session.roomId) {
        S.session.roomId = resolvedId;
        S.roomId = resolvedId;
      }
      const rememberedRaw = localStorage.getItem(`${QUALITY_KEY}${detailPlatform}`);
      // getItem 缺键返回 null，Number(null) 是 0，会被当成「记住第 0 档」，默认清晰度就永远不生效。
      const remembered = rememberedRaw === null || rememberedRaw === '' ? NaN : Number(rememberedRaw);
      // 虎牙 4K/20M 带宽要求高，首次进入默认选蓝光4M。
      const huyaDefault = S.session.qualities.findIndex((name) => name.includes('4M'));
      const defaultQuality = S.pickDefaultQuality(detailPlatform, huyaDefault);
      S.session.qualityIndex =
        state.settings.player.rememberQuality &&
        Number.isInteger(remembered) &&
        remembered >= 0 &&
        remembered < S.session.qualities.length
          ? remembered
          : defaultQuality;
      state.platform = detailPlatform;
      S.renderRoomHeader();
      // 未登录时平台会限制最高画质；进入房间明确提示一次。
      if (!loadLogin(detailPlatform)?.cookie) {
        if (detailPlatform === 'bilibili') {
          showToast('B 站未登录，无法开启最高画质', 'info', 5000);
        } else if (detailPlatform === 'douyu') {
          showToast('斗鱼未登录，最高画质仅可体验 10 分钟', 'info', 5000);
        }
      }
      S.renderFollowState();
      recordHistory({ ...payload.detail, platform: detailPlatform });
      touchFollowVisit(detailPlatform, S.session.roomId);
      // 进房即确认了这一间的开播状态，关注列表里同步。
      updateFollow(detailPlatform, S.session.roomId, {
        live: Boolean(payload.detail.live),
        checked_at: Date.now(),
      });
      // 补历史 SC，须在首次 setChatTab 之前完成。
      S.backfillSuperChats(payload.detail.super_chats);
      S.setChatTab('chat');
      // 弹幕还没到时聊天区先给骨架，第一条消息到达后换成正片。
      S.showChatSkeleton();
      S.setQualityLabel();
      // 弹幕与直播流是两条独立连接：先连弹幕再取流，互不等待。
      S.startDanmaku();
      if (!payload.detail.live || !S.session.qualities.length) {
        // 未开播也要保留房间头、关注/取关和主播信息，只是不取流。
        S.$('ctrl-quality').disabled = true;
        S.$('ctrl-line').disabled = true;
        S.setHint({
          // 这里只处理直播流状态，弹幕状态由横幅展示。
          text: payload.detail.live ? '当前没有可用的直播流' : '主播当前未开播，开播后可以刷新进入',
          actions: `${buttonHtml({ label: '刷新房间', variant: 'primary', nav: true, id: 'hint-reopen' })}`,
        });
        S.hint.querySelector('#hint-reopen')?.addEventListener('click', () => {
          S.ctx.openRoom(S.session.platform, S.session.roomId);
        });
        S.updateClock();
        return;
      }
      await S.refreshStream();
      // await 期间可能已经退出直播间，cleanup 清过的定时器不能再建回来。
      if (S.session.destroyed) return;
      if (state.settings.player.muteOnStart && !S.isMuted()) S.toggleMute();
      // 已经全屏时不再按设置切一次，否则等于把它关掉。
      // 延迟期间可能已经退出直播间，回调里再确认一次，别把别的页面切进全屏。
      if (state.settings.player.autoFullscreen && !S.session.screenResumed) {
        setTimeout(() => {
          if (!S.session.destroyed) S.toggleFullscreen();
        }, 300);
      }
      S.updateClock();
      if (!S.session.clockTimer) S.session.clockTimer = setInterval(S.updateClock, 1000);
      // 不按固定间隔重取流；卡顿检测在 6 秒无进展时换线或重取。
      S.session.lastProgressTime = S.video.currentTime;
      S.session.lastProgressAt = Date.now();
      S.session.stallTimer = setInterval(() => {
        if (S.session.destroyed || S.session.streamDead || S.video.paused) return;
        const now = Date.now();
        // 延迟兜底：落后超过 30 秒时跳回最新位置，日常抖动不处理。
        const bufferedEnd = S.video.buffered.length
          ? S.video.buffered.end(S.video.buffered.length - 1)
          : 0;
        if (bufferedEnd - S.video.currentTime > 30) {
          const target = Math.max(0, bufferedEnd - 2);
          S.video.currentTime = target;
          S.session.lastProgressTime = target;
          S.session.lastProgressAt = now;
          return;
        }
        if (Math.abs(S.video.currentTime - S.session.lastProgressTime) > 0.4) {
          S.session.lastProgressTime = S.video.currentTime;
          S.session.lastProgressAt = now;
          // 画面在动了，说明流是好的，把「连续失败」计数清掉。
          S.session.stallRetries = 0;
          return;
        }
        // 缓冲耗尽时 readyState 会掉到 2 以下，正是最需要兜底的时候；
        // 只是首帧/重新缓冲期间多给一点时间，别刚进房就换线。
        const stalledFor = now - S.session.lastProgressAt;
        const threshold = S.video.readyState < 2 ? 12000 : 6000;
        if (stalledFor < threshold) return;
        S.session.lastProgressAt = now;
        if (!state.settings.player.autoRefresh) {
          S.setHint({ text: '直播流已停止，可以刷新继续观看', actions: `${buttonHtml({ label: '刷新', variant: 'primary', nav: true, id: 'hint-retry' })}` });
          S.bindHintActions();
          return;
        }
        // 连续重连无进展视为已下播，停止自动重试。
        S.session.stallRetries += 1;
        if (S.session.stallRetries > 3) {
          S.session.stallRetries = 0;
          S.session.streamDead = true;
          // 弹幕是另一条连接，按弹幕连接自身的状态判断。
          const danmakuAlive = S.session.danmakuStatus?.state === 'connected';
          S.setHint({
            text: danmakuAlive
              ? '直播流已停止（主播可能已下播），弹幕仍在接收；稍后可以刷新重试'
              : '直播流已停止（主播可能已下播），稍后可以刷新重试',
            actions: `${buttonHtml({ label: '刷新', variant: 'primary', nav: true, id: 'hint-retry' })}`,
          });
          S.bindHintActions();
          return;
        }
        // 优先换线；线路用尽后重取流。两种情况都不需要用户操作。
        if (S.session.lines.length > 1 && S.session.lineFailures < S.session.lines.length) {
          S.session.lineFailures += 1;
          showToast('直播流卡顿，正在切换线路…');
          S.playLine((S.session.lineIndex + 1) % S.session.lines.length);
        } else {
          S.session.lineFailures = 0;
          showToast('直播流卡顿，正在重新连接…');
          S.refreshStream();
        }
      }, 3000);
      S.wake();
    } catch (error) {
      if (S.session.destroyed) return;
      S.session.failed = true;
      S.setHint({
        text: `打不开这个直播间：${error}`,
        actions: `${buttonHtml({ label: '返回', nav: true, id: 'hint-back' })}${buttonHtml({ label: '在浏览器打开', id: 'hint-browser' })}${buttonHtml({ label: '重试', variant: 'primary', nav: true, id: 'hint-retry' })}`,
      });
      S.hint.querySelector('#hint-back')?.addEventListener('click', () => S.ctx.back());
      S.bindHintActions();
      S.$('room-title').textContent = '打开失败';
    }
  }
  Object.assign(S, { boot });
}

export function initBoot(S) {

  // ------------------------------------------------------------ 键盘

  S.onKeyDown = (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    if (event.key === 'Escape') {
      // 桌面全屏交给浏览器自己处理 Esc（它会退出 Fullscreen API）。
      if (document.fullscreenElement) return;
      // 有弹窗或菜单时先关浮层，Esc 只退一层。
      if (document.querySelector('.modal-overlay, .menu-overlay')) return;
      event.preventDefault();
      // 安卓剧场模式没有浏览器那一层，Esc（外接键盘）自己退全屏，别一把退出直播间。
      if (S.page.classList.contains('is-theater')) {
        S.setTheater(false);
        return;
      }
      S.ctx.back();
      return;
    }
    if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      S.toggleFullscreen();
      return;
    }
    if (event.key === 'd' || event.key === 'D') {
      event.preventDefault();
      S.setDanmakuEnabled(!S.session.danmakuEnabled);
      return;
    }
    if (event.key === 's' || event.key === 'S') {
      event.preventDefault();
      S.toggleMute(true);
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const step = Number(state.settings.live.wheelStep) || 10;
      S.nudgeVolume(event.key === 'ArrowUp' ? step : -step);
      S.wake();
    }
  };
  document.addEventListener('keydown', S.onKeyDown, true);
  S.onFullscreenChange = () => {
    const active = Boolean(document.fullscreenElement);
    S.page.classList.toggle('is-fullscreen', active);
    S.$('ctrl-fullscreen').innerHTML = icon(active ? 'fullscreenExit' : 'fullscreen', 21);
    S.$('room-back').title = active ? '退出全屏' : '返回';
    S.wake();
  };
  document.addEventListener('fullscreenchange', S.onFullscreenChange);

  initVolume(S);
  attachVolumeBoost(S.video);
  attachVolumeBoost(S.videoB);
  S.applyScaleMode(state.settings.player.scaleMode);
  S.updateVolumeIcon();
  S.updatePlayIcon();
  // 插入 DOM 后按 rAF 测量控制条宽度，窗口变化时重算，并同步舞台高度。
  S.onControlResize = () => S.relayoutPlayer();
  window.addEventListener('resize', S.onControlResize);
  S.portraitQuery.addEventListener?.('change', S.onControlResize);
  // 切清晰度会换分辨率，比例可能从 9:16 变成 16:9（或反过来），重新量一次。
  S.onVideoResize = () => S.relayoutPlayer();
  S.video.addEventListener('resize', S.onVideoResize);
  S.videoB.addEventListener('resize', S.onVideoResize);
  // 安卓返回键退全屏（app.js 的 handleAndroidBack 统一处理按键，这里只负责收布局）。
  S.onExitTheater = () => {
    if (S.page.classList.contains('is-theater')) S.setTheater(false);
  };
  window.addEventListener('starveil:exit-theater', S.onExitTheater);
  document.getElementById('view').appendChild(S.page);
  // 已经在全屏里换过来的，接上全屏标记；剧场模式同理。
  S.session.screenResumed = S.resumePlayerScreen();
  // 插进 DOM、量得到宽度之后再把主色条摆到「聊天」下面。
  S.syncChatTabUnderline();
  requestAnimationFrame(S.onControlResize);
  S.boot();

  S.result = () => {
    S.session.destroyed = true;
    // 退出前把还没落盘的音量改动补上，之后视频元素随之移除。
    S.flushVolume?.();
    // 退出直播间前把最后一段时长落盘，这也是「关窗即退出」时唯一可靠的结算点。
    S.stopWatchClock();
    clearInterval(S.session.watchTimer);
    window.removeEventListener('pagehide', S.flushWatchOnHide);
    document.removeEventListener('visibilitychange', S.onVisibilityChange);
    document.removeEventListener('visibilitychange', S.onVolumeHide);
    window.removeEventListener('pagehide', S.onVolumePageHide);
    // 聊天页签色条的窗口监听与列表尺寸观察器随房间一并销毁。
    S.chatNav?.destroy();
    S.chatNav = null;
    S.chatResizeObserver.disconnect();
    if (S.chatResizeHandle) cancelAnimationFrame(S.chatResizeHandle);
    clearTimeout(S.session.idleTimer);
    clearTimeout(S.wakeClickTimer);
    S.wakeClickGuard = false;
    clearTimeout(S.hudTimer);
    S.stopDelayGate?.();
    S.stage.removeEventListener('touchstart', S.onGestureStart);
    S.stage.removeEventListener('touchmove', S.onGestureMove);
    S.stage.removeEventListener('touchend', S.onGestureEnd);
    S.stage.removeEventListener('touchcancel', S.onGestureEnd);
    clearInterval(S.session.clockTimer);
    clearInterval(S.session.statsTimer);
    clearInterval(S.session.danmakuStatsTimer);
    // 浮窗挂在 body 上，离开房间要一并摘掉。
    S.session.danmakuStatsPanel?.remove();
    S.session.danmakuStatsPanel = null;
    clearInterval(S.session.infoTimer);
    clearInterval(S.session.stallTimer);
    clearTimeout(S.session.renewTimer);
    for (const timer of S.session.scTimers.values()) clearTimeout(timer);
    S.session.scTimers.clear();
    for (const timer of S.session.scFloatTimers.values()) clearTimeout(timer);
    S.session.scFloatTimers.clear();
    S.disposeScOverlay?.();
    clearInterval(S.delayPanelTimer);
    S.delayPanelTimer = 0;
    clearInterval(S.session.scSweep);
    if (S.session.pipWatch) {
      clearInterval(S.session.pipWatch);
      S.session.pipWatch = 0;
    }
    document.documentElement.classList.remove('is-pip');
    S.page.classList.remove('is-pip');
    S.danmaku?.destroy();
    S.cancelChatFlush();
    S.session.resizerCleanup?.();
    S.session.resizerCleanup = null;
    S.video.removeEventListener('timeupdate', S.purgeExpiredSc);
    document.removeEventListener('keydown', S.onKeyDown, true);
    document.removeEventListener('pointerdown', S.onVolumeOutside, true);
    document.removeEventListener('fullscreenchange', S.onFullscreenChange);
    window.removeEventListener('resize', S.onControlResize);
    S.portraitQuery.removeEventListener?.('change', S.onControlResize);
    window.removeEventListener('starveil:exit-theater', S.onExitTheater);
    if (typeof state.unlistenDanmaku === 'function') state.unlistenDanmaku();
    state.unlistenDanmaku = null;
    if (typeof state.unlistenDanmakuStatus === 'function') state.unlistenDanmakuStatus();
    state.unlistenDanmakuStatus = null;
    if (S.statusHideTimer) {
      clearTimeout(S.statusHideTimer);
      S.statusHideTimer = 0;
    }
    if (S.statusFadeTimer) {
      clearTimeout(S.statusFadeTimer);
      S.statusFadeTimer = 0;
    }
    api.leaveRoom(S.session.key || '').catch(() => {});
    detachVolumeBoost(S.video);
    detachVolumeBoost(S.videoB);
    S.destroyPlayer();
    // 同屏的 B 路是独立播放器，需单独收掉。
    S.dual.destroy();
    S.session.pipObserver?.disconnect();
    S.session.pipObserver = null;
    // 直播间换直播间时全屏跟到新页；真正退出直播间才退全屏、还原方向。
    if (state.page === 'room') S.carryPlayerScreen();
    else S.dropPlayerScreen();
    document.title = 'Starveil';
    state.room = null;
  };
}
