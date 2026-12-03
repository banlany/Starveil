// menus：函数注册与初始化。
// 直播间：mpegts 播放、滚动弹幕、聊天面板、清晰度/线路、全屏。
import { api, canonicalImage, formatOnline, normalizePlatform, roomUrl } from '../api.js';
import { createDanmakuLayer } from '../danmaku/index.js';
import { DANMAKU_PRESETS, FPS_OPTIONS, PERF_OPTIONS } from '../danmaku/config.js';
import { signDouyinDanmaku } from '../douyin-sign-bridge.js';
import { expandDouyinEmoticons } from '../douyin-emoji.js';
import { plainEmoticonText } from '../danmaku/emoticon-text.js';
import { createDualPlayback, seekInBuffer } from '../dual-player.js';
import { BUFFER_PRESETS, flvBufferOptions, hlsBufferOptions } from '../player-buffer.js';
import { icon, PLATFORM_META, platformIcon } from '../icons.js';
import { IS_MOBILE } from '../platform.js';
import { openFontPicker, fontLabelOf } from '../font-picker.js';
import { bindHorizontalSwipe } from '../swipe.js';
import {
  addWatchTime,
  DEFAULT_SETTINGS,
  isFollowing,
  loadFollow,
  loadLogin,
  recordHistory,
  saveSettings,
  state,
  toggleFollow,
  touchFollowVisit,
  updateFollow,
} from '../store.js';
import {
  avatarHtml,
  bindImageFallback,
  confirmDialog,
  escapeHtml,
  openMenu,
  openModal,
  promptDialog,
  toast,
} from '../ui.js';
import { currentMotion, motionDelay } from '../motion.js';

import * as cfg from './config.js';
import { presetChoices, fixedChoices, platformBadge } from './format.js';
const { MAX_MESSAGES, QUALITY_KEY, REFRESH_INFO_INTERVAL, SC_BACKFILL_MIN_MS, SC_FLOAT_MIN_MS, SC_PRICE_FULL, SC_FLOAT_MAX_CHOICES, SC_FLOAT_MAX_DEFAULT, CS_PRESETS, SCALE_MODES } = cfg;

export function registerMenus(S) {
  function sleepTimerItem() {
    const info = S.ctx.sleepTimer?.() || { enabled: false, minutes: 0, remaining: 0 };
    const minutes = Math.ceil(info.remaining / 60000);
    return {
      label: '定时关闭',
      icon: 'timer',
      value: info.enabled ? `${minutes} 分钟后退出` : '',
      active: info.enabled,
      onClick: () => showSleepTimerMenu(),
    };
  }
  function showSleepTimerMenu() {
    const anchor = S.$('room-more');
    const info = S.ctx.sleepTimer?.() || { enabled: false, minutes: 60, remaining: 0 };
    const remaining = Math.ceil(info.remaining / 60000);
    const items = [15, 30, 60, 120].map((minutes) => {
      const active = info.enabled && info.minutes === minutes;
      return {
        label: `${minutes} 分钟后关闭`,
        active,
        value: active ? `剩 ${remaining} 分钟` : '',
        onClick: () => applySleepTimer(minutes),
      };
    });
    if (info.enabled) {
      items.push({ separator: true });
      items.push({ label: '取消定时关闭', icon: 'close', onClick: () => applySleepTimer(0) });
    }
    items.push({ separator: true });
    items.push({ label: '与「设置 → 播放与直播」同步', icon: 'info' });
    openMenu(anchor, items, { align: 'end', placement: 'bottom' });
  }
  function applySleepTimer(minutes) {
    S.ctx.setSleepTimer?.(minutes);
    if (minutes > 0) {
      toast(`将在 ${minutes} 分钟后关闭应用`, 'info', 4000);
    } else {
      toast('已取消定时关闭');
    }
  }
  function showMoreMenu() {
    const anchor = S.$('room-more');
    const items = [];
    // 「更多」始终显示全量入口。
    const quality = S.session.qualities[S.session.qualityIndex];
    items.push({
      label: '清晰度',
      icon: 'quality',
      value: quality || '',
      onClick: () => S.showQualityMenu(anchor, 'bottom'),
    });
    items.push({
      label: '线路',
      icon: 'route',
      value: S.session.lines.length ? `${S.session.lineIndex + 1} / ${S.session.lines.length}` : '未取到',
      onClick: () => S.showLineMenu(anchor, 'bottom'),
    });
    if (IS_MOBILE) {
      items.push({ label: '小窗播放', icon: 'screen', onClick: S.togglePip });
    }
    items.push({ separator: true });
    items.push(
      sleepTimerItem(),
      { separator: true },
      { label: '刷新直播流', icon: 'refresh', onClick: () => S.manualRefreshStream() },
      { label: '在浏览器打开', icon: 'link', onClick: () => S.openExternal(S.session.detail?.url || roomUrl(S.session.platform, S.session.roomId)) },
      { label: '复制直播流', icon: 'copy', onClick: S.copyStream },
      { label: '复制直播间链接', icon: 'copy', onClick: S.copyRoomLink },
      { separator: true },
      { label: '房间信息', icon: 'info', onClick: showRoomInfo },
      { label: '播放统计', icon: 'stats', onClick: showPlaybackStats },
    );
    openMenu(anchor, items);
  }
  function showPlaybackStats() {
    const body = document.createElement('div');
    body.className = 'stats-body';
    const table = document.createElement('div');
    table.className = 'info-table';
    body.appendChild(table);

    /// 当前已缓冲到的位置比播放点靠后多少秒。
    function bufferedAhead() {
      let end = 0;
      for (let index = 0; index < S.video.buffered.length; index += 1) {
        if (S.video.buffered.start(index) <= S.video.currentTime && S.video.currentTime <= S.video.buffered.end(index)) {
          end = Math.max(end, S.video.buffered.end(index));
        }
      }
      return Math.max(0, end - S.video.currentTime);
    }

    // 帧率只能靠「两次采样之间解码了多少帧」算：mpegts 只给累计帧数。
    let lastFrames = 0;
    let lastAt = 0;
    let fps = 0;

    // hls.js 按分片加载，单次采样常为 0，取最近 5 秒的字节增量换算速率。
    const byteWindow = [];

    /// 码率：FLV 取 mpegts 的 speed（KB/s），HLS 取分片字节增量。
    function currentBitrate(speedKb, nowAt) {
      if (speedKb > 0) return `${((speedKb * 8) / 1024).toFixed(2)} Mbps`;
      if (!S.session.bytesLoaded) return '—';
      byteWindow.push({ at: nowAt, bytes: S.session.bytesLoaded });
      while (byteWindow.length > 1 && nowAt - byteWindow[0].at > 5000) byteWindow.shift();
      const first = byteWindow[0];
      const span = nowAt - first.at;
      if (span < 1000) return '—';
      const kbps = ((S.session.bytesLoaded - first.bytes) * 1000) / span / 1024;
      return kbps > 0 ? `${((kbps * 8) / 1024).toFixed(2)} Mbps` : '—';
    }

    function paint() {
      const quality = S.session.qualities[S.session.qualityIndex] || '未知';
      const lines = S.session.lines.length ? `线路 ${S.session.lineIndex + 1} / 共 ${S.session.lines.length} 条` : '未取到直播流';
      const resolution = S.video.videoWidth && S.video.videoHeight ? `${S.video.videoWidth} × ${S.video.videoHeight}` : '未知';
      const playState = S.video.paused
        ? '已暂停'
        : S.video.readyState >= 3
          ? '播放中'
          : S.video.readyState >= 2
            ? '缓冲中'
            : '等待数据';
      const ahead = bufferedAhead();
      const qualityInfo = typeof S.video.getVideoPlaybackQuality === 'function' ? S.video.getVideoPlaybackQuality() : null;
      const decoded = Number(qualityInfo?.totalVideoFrames) || 0;
      const dropped = Number(qualityInfo?.droppedVideoFrames) || 0;
      const intact = decoded > 0 ? `${(((decoded - dropped) / decoded) * 100).toFixed(2)}%` : '—';
      // mpegts 的其余标量统计字段；HLS 没有 statisticsInfo。
      const stats = S.session.player?.statisticsInfo || {};
      const nowAt = performance.now();
      const bitrate = currentBitrate(Number(stats.speed) || 0, nowAt);
      if (lastAt && nowAt > lastAt && decoded > lastFrames) {
        fps = ((decoded - lastFrames) * 1000) / (nowAt - lastAt);
      }
      lastFrames = decoded;
      lastAt = nowAt;
      const frameRate = fps > 0 ? `${fps.toFixed(1)} fps` : '—';
      const extra = Object.entries(stats)
        .filter(
          ([key, value]) =>
            !['playerType', 'decodedFrames', 'droppedFrames', 'speed'].includes(key) &&
            typeof value !== 'object',
        )
        .map(([key, value]) => `<div><span>${escapeHtml(key)}</span><b>${escapeHtml(String(value))}</b></div>`)
        .join('');
      table.innerHTML = `
        <div><span>清晰度</span><b>${escapeHtml(quality)}</b></div>
        <div><span>线路</span><b>${escapeHtml(lines)}</b></div>
        <div><span>分辨率</span><b>${escapeHtml(resolution)}</b></div>
        <div><span>码率</span><b>${escapeHtml(bitrate)}</b></div>
        <div><span>帧率</span><b>${escapeHtml(frameRate)}</b></div>
        <div><span>播放状态</span><b>${escapeHtml(playState)}</b></div>
        <div><span>缓冲</span><b>${ahead.toFixed(1)} 秒</b></div>
        <div><span>已解码帧</span><b>${decoded}</b></div>
        <div><span>丢帧</span><b>${dropped}（完好率 ${intact}）</b></div>
        ${extra}`;
    }

    paint();
    clearInterval(S.session.statsTimer);
    S.session.statsTimer = setInterval(() => {
      if (S.session.destroyed) {
        clearInterval(S.session.statsTimer);
        S.session.statsTimer = 0;
        return;
      }
      paint();
    }, 1000);

    openModal({
      title: '播放统计',
      subtitle: '每秒刷新',
      width: 460,
      body,
      actions: [{ label: '关闭', kind: 'primary' }],
      onClose: () => {
        clearInterval(S.session.statsTimer);
        S.session.statsTimer = 0;
      },
    });
  }
  function showRoomInfo() {
    const detail = S.session.detail;
    if (!detail) return;
    // 竖屏下左下角的时长被收起，这里补一行。
    const startedAt = Number(detail.live_start_time) > 0 ? Number(detail.live_start_time) * 1000 : 0;
    const liveDuration = startedAt ? S.formatDuration(Date.now() - startedAt) : '未提供';
    // 房间信息列全量口径：热度 / 人气照常显示，聊天区右侧只放观众与守卫数。
    const onlineLabel = S.AUDIENCE_LABEL[S.session.platform] || '人气';
    const viewers = Number(detail.viewers) || 0;
    const viewersRow = viewers > 0
      ? `<div><span>看过</span><b>${formatOnline(viewers)}</b></div>`
      : '';
    // 守卫人数（B 站大航海 / 虎牙守护）与斗鱼实时推来的钻粉、在线。
    const stats = S.session.stats || {};
    const statsRow = (label, value) => {
      const count = Number(value) || 0;
      return count > 0 ? `<div><span>${label}</span><b>${formatOnline(count)}</b></div>` : '';
    };
    const guardsRow = statsRow(S.GUARD_LABEL[S.session.platform] || '大航海', Number(detail.guard_count) || stats.guards);
    const fansRow = statsRow('钻粉', stats.fans);
    openModal({
      title: '房间信息',
      width: 520,
      body: `
        <div class="info-table">
          <div><span>平台</span><b>${escapeHtml(PLATFORM_META[S.session.platform]?.name || S.session.platform)}</b></div>
          <div><span>房间号</span><b>${escapeHtml(S.session.roomId)}</b></div>
          <div><span>主播</span><b>${escapeHtml(detail.user_name || '')}</b></div>
          <div><span>分区</span><b>${escapeHtml(detail.area || '未提供')}</b></div>
          <div><span>${onlineLabel}</span><b>${formatOnline(detail.online)}</b></div>
          ${viewersRow}
          ${guardsRow}
          ${fansRow}
          <div><span>状态</span><b>${detail.live ? '直播中' : '未开播'}</b></div>
          <div><span>已直播</span><b>${escapeHtml(liveDuration)}</b></div>
          <div><span>直播流</span><b>${S.session.lines.length} 条线路 / ${S.session.qualities.length} 档清晰度</b></div>
        </div>`,
      actions: [{ label: '关闭', kind: 'primary' }],
    });
  }
  function openDanmakuSettingsModal() {
    const body = document.createElement('div');
    body.className = 'room-settings-modal';
    openModal({
      title: '弹幕与SC设置',
      subtitle: '弹幕 / 屏蔽 / SC',
      width: 420,
      body,
    });
    S.renderChatSettings(body);
  }
  function openQuickSettings() {
    openMenu(S.$('ctrl-settings'), [
      {
        label: '弹幕与SC设置',
        icon: 'danmaku',
        onClick: () => {
          // 铺满时聊天栏隐藏，两种全屏都改用弹窗展示设置。
          if (S.isPlayerFullscreen()) {
            openDanmakuSettingsModal();
          } else {
            S.setChatCollapsed(false);
            S.setChatTab('settings');
          }
        },
      },
      {
        label: '画面尺寸',
        icon: 'player',
        value: SCALE_MODES.find(([value]) => value === state.settings.player.scaleMode)?.[1] || '适应',
        onClick: showScaleMenu,
      },
      {
        label: '播放缓冲',
        icon: 'signal',
        value: BUFFER_PRESETS[state.settings.player.buffer]?.label || '标准',
        onClick: showBufferMenu,
      },
      {
        label: '立即同步',
        icon: 'sync',
        value: S.session.playerReady ? `落后 ${S.bufferedAhead().toFixed(1)} 秒` : '未播放',
        onClick: S.syncToLiveEdge,
      },
      {
        label: '只播放音频',
        icon: 'volume',
        // 同屏时无意义（A 只有声音），入口保留以免菜单长度随状态变化。
        value: S.session.audioOnlyUser ? '开启' : '关闭',
        active: S.session.audioOnlyUser,
        onClick: () => S.setAudioOnlyByUser(!S.session.audioOnlyUser),
      },
      {
        label: '延迟播放',
        icon: 'delay',
        value: Number(S.session.delaySec) > 0 ? `${Number(S.session.delaySec).toFixed(1)} 秒` : '关闭',
        onClick: S.openDelayPanel,
      },
      {
        label: '同屏播放',
        icon: 'dual',
        // B 的名字做值：一眼看出现在台前是谁，不用再点进去确认。
        value: S.dual.state.open ? shortDualTitle(S.dual.state.title) : '关闭',
        onClick: S.openDualPanel,
      },
    ], { align: 'end', placement: 'top' });
  }
  function shortDualTitle(title) {
    const text = String(title || '已开启');
    return text.length > 8 ? `${text.slice(0, 8)}…` : text;
  }
  function applyScaleMode(mode) {
    const fit = mode === 'cover' ? 'cover' : mode === 'fill' ? 'fill' : 'contain';
    S.video.style.objectFit = fit;
    // 同屏时台前是 B，两路共用同一个缩放方式，切档位才看不出差异。
    S.videoB.style.objectFit = fit;
  }
  function showScaleMenu() {
    const current = state.settings.player.scaleMode;
    openMenu(
      S.$('ctrl-settings'),
      SCALE_MODES.map(([value, label]) => ({
        label,
        active: current === value,
        onClick: () => {
          state.settings.player.scaleMode = value;
          saveSettings();
          applyScaleMode(value);
        },
      })),
      { align: 'end', placement: 'top' }
    );
  }
  function showBufferMenu() {
    const current = state.settings.player.buffer;
    openMenu(
      S.$('ctrl-settings'),
      Object.entries(BUFFER_PRESETS).map(([value, preset]) => ({
        label: preset.label,
        active: current === value,
        onClick: () => {
          if (state.settings.player.buffer === value) return;
          state.settings.player.buffer = value;
          saveSettings();
          if (S.session.lines.length) S.playLine(S.session.lineIndex);
          toast(`播放缓冲：${preset.label}`, 'info', 2000);
        },
      })),
      { align: 'end', placement: 'top' }
    );
  }
  Object.assign(S, { sleepTimerItem, showSleepTimerMenu, applySleepTimer, showMoreMenu, showPlaybackStats, showRoomInfo, openDanmakuSettingsModal, openQuickSettings, shortDualTitle, applyScaleMode, showScaleMenu, showBufferMenu });
}

export function initMenus(S) {




  /// 播放统计弹窗：每秒刷新，关闭时清除定时器。



  /// 控制条齿轮：只放直播间独有的设置与画面尺寸切换。

  /// 菜单右侧的值只放得下几个字。

  /// 画面尺寸：和设置页「播放 → 画面尺寸」写同一份配置，改完立刻作用于当前画面。


  /// 播放缓冲：和设置页「播放与直播 → 播放缓冲」是同一份配置。
  /// 缓冲参数只在建播放器时生效，改完按当前线路重开一次。

  /// 立即同步：跳到已缓冲末端前 1 秒，把落后的进度一次吃掉。
  /// 「延迟播放」是用户主动拉开的进度，同步前先关掉，否则一同步就把延迟抹平了。
}
