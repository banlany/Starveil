// 控制条与房间头部的弹出菜单。
import { formatOnline, roomUrl } from '../api.js';
import { BUFFER_PRESETS } from '../player-buffer.js';
import { icon, PLATFORM_META } from '../icons.js';
import { IS_MOBILE } from '../platform.js';
import { saveSettings, state } from '../store.js';
import { escapeHtml, openMenu, openModal, toast } from '../ui.js';
import * as cfg from './config.js';
const { SCALE_MODES, objectFitFor } = cfg;

export function registerMenus(S) {
  // 弹幕性能浮窗拖动后的位置，重开时沿用。
  let perfPos = null;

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
      { label: '弹幕性能', icon: 'perf', onClick: showDanmakuStats },
    );
    openMenu(anchor, items);
  }
  function showPlaybackStats() {
    const body = document.createElement('div');
    body.className = 'stats-body';
    const table = document.createElement('div');
    table.className = 'info-table';
    body.appendChild(table);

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
      const ahead = S.bufferedAhead();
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
  /// 弹幕性能：以出帧达成率、canvas 刷新抖动与位移抖动反映实际观感，
  /// 拥塞程度（延迟、丢弃）分开判级；时序追赶只作参考，技术细节作次要信息。
  function showDanmakuStats() {
    if (!S.danmaku) {
      toast('弹幕还没有初始化', 'info');
      return;
    }
    closeDanmakuStats();
    const panel = document.createElement('div');
    panel.className = 'perf-float';
    panel.innerHTML = `
      <div class="perf-float-head">
        <span>${icon('perf', 15)}弹幕性能</span>
        <button class="icon-btn perf-float-close" aria-label="关闭">${icon('close', 16)}</button>
      </div>
      <div class="info-table"></div>`;
    const table = panel.querySelector('.info-table');
    S.session.danmakuStatsPanel = panel;

    function paint() {
      const stats = S.danmaku.sampleStats();
      const backend = stats.backend === 'webgpu' ? 'WebGPU' : stats.backend === '2d' ? 'Canvas 2D' : '未知';
      const canvas = stats.canvasWidth
        ? `${stats.canvasWidth} × ${stats.canvasHeight}（像素比 ${stats.dpr}）`
        : '—';
      const video = stats.videoWidth ? `${stats.videoWidth} × ${stats.videoHeight}` : '未知';
      const videoDrop = stats.videoFrames ? `${stats.videoDropped} / ${stats.videoFrames}` : '—';
      const hasDanmaku = (stats.active || 0) > 0;
      const drawFps = stats.drawFps || 0;
      const rafFps = stats.rafFps || 0;
      const fpsLimit = stats.fpsLimit || 0;
      // 提交抖动是 canvas 真正上屏的节拍抖动，作流畅度主判据；
      // 呈现抖动（vsync 节拍）与主线程响应延迟只作环境参考，不参与判级。
      const submitJitter = stats.submitJitter;
      const presentJitter = stats.presentJitter;
      const mainLagP95 = stats.mainLagP95;
      const jitter = stats.motionJitter;
      const latency = stats.latency || {};
      const p50 = Math.round(latency.p50 || 0);
      const p95 = Math.round(latency.p95 || 0);
      const samples = latency.samples || 0;
      const windowSec = Math.round((stats.congestionWindowMs || 5000) / 1000);
      const dropRate = (stats.dropRate || 0) * 100;
      // 目标出帧率：限帧时按设定值，跟随屏幕时按 rAF 刷新率。达成率 1 表示满帧。
      const expectedFps = fpsLimit >= 10 ? fpsLimit : rafFps;
      const capture = expectedFps > 0 ? drawFps / expectedFps : 0;
      // 流畅度三项：出帧达成率、canvas 提交抖动、逐帧位移抖动。
      // 呈现抖动（vsync）与主线程响应属环境/诊断信息，时序追赶与观感弱相关，均不参与判级。
      const captureLevel = !hasDanmaku || capture >= 0.9 ? 'good' : capture >= 0.7 ? 'warn' : 'bad';
      const submitLevel = !hasDanmaku || submitJitter == null || submitJitter <= 10 ? 'good' : submitJitter <= 25 ? 'warn' : 'bad';
      const jitterLevel = !hasDanmaku || jitter == null || jitter <= 5 ? 'good' : jitter <= 15 ? 'warn' : 'bad';
      const smoothLevels = [captureLevel, submitLevel, jitterLevel];
      const smoothOverall = smoothLevels.includes('bad') ? 'bad' : smoothLevels.includes('warn') ? 'warn' : 'good';
      const smoothText = !hasDanmaku ? '无弹幕' : { good: '流畅', warn: '偶有卡顿', bad: '明显卡顿' }[smoothOverall];
      // 排队、延迟、丢弃是「拥塞程度」，与视觉流畅度分开评价；延迟与丢弃都取最近时间窗。
      const latencyLevel = !hasDanmaku || samples === 0 || p95 <= 200 ? 'good' : p95 <= 500 ? 'warn' : 'bad';
      const dropLevel = !hasDanmaku || samples === 0 || dropRate <= 1 ? 'good' : dropRate <= 5 ? 'warn' : 'bad';
      const congestionLevels = [latencyLevel, dropLevel];
      const congestionOverall = congestionLevels.includes('bad') ? 'bad' : congestionLevels.includes('warn') ? 'warn' : 'good';
      const congestionText = !hasDanmaku ? '—' : { good: '顺畅', warn: '偶有迟到', bad: '明显拥塞' }[congestionOverall];
      const fpsText = hasDanmaku ? `${rafFps || '—'} / ${drawFps} fps${fpsLimit >= 10 ? `（限 ${fpsLimit}）` : ''}` : '无弹幕';
      const gpuText = stats.gpuMs == null ? '不支持' : `${stats.gpuMs.toFixed(2)} ms/帧`;
      table.innerHTML = `
        <div><span>流畅度</span><b class="${smoothOverall}">${smoothText}</b></div>
        <div><span>屏幕 / 出帧</span><b class="${captureLevel}">${fpsText}</b></div>
        <div><span>提交抖动</span><b class="${submitLevel}">${hasDanmaku && submitJitter != null ? `${submitJitter.toFixed(1)}%` : '—'}</b></div>
        <div><span>位移抖动</span><b class="${jitterLevel}">${hasDanmaku && jitter != null ? `${jitter.toFixed(1)}%` : '—'}</b></div>
        <div class="perf-sep"></div>
        <div><span>拥塞程度</span><b class="${congestionOverall}">${congestionText}</b></div>
        <div><span>上屏延迟 p95</span><b class="${latencyLevel}">${hasDanmaku && samples ? `${p95} ms（中位 ${p50}）` : '—'}</b></div>
        <div><span>弹幕丢弃</span><b class="${dropLevel}">${hasDanmaku && samples ? `${dropRate.toFixed(1)}%（近 ${windowSec} 秒）` : '—'}</b></div>
        <div><span>排队</span><b>${stats.queued || 0} 条</b></div>
        <div class="perf-sep"></div>
        <div><span>屏上弹幕</span><b>${stats.active || 0} 条</b></div>
        <div><span>渲染后端</span><b>${escapeHtml(backend)}</b></div>
        <div><span>弹幕画布</span><b>${escapeHtml(canvas)}</b></div>
        <div><span>位图缓存</span><b>${stats.cached || 0} 张</b></div>
        <div><span>渲染线程耗时</span><b>${stats.tick || 0} ms/帧</b></div>
        <div><span>GPU 合成耗时</span><b>${escapeHtml(gpuText)}</b></div>
        <div><span>呈现抖动（参考）</span><b>${hasDanmaku && presentJitter != null ? `${presentJitter.toFixed(1)}% · vsync ${rafFps || '—'}` : '—'}</b></div>
        <div><span>主线程延迟（参考）</span><b>${hasDanmaku && mainLagP95 != null ? `p95 ${mainLagP95} ms` : '—'}</b></div>
        <div><span>卡顿丢时（参考）</span><b>${hasDanmaku ? `每秒丢弃 ${stats.dropped || 0} ms · 钳制 ${stats.clamp || 0} 次` : '—'}</b></div>
        <div><span>视频画面</span><b>${escapeHtml(video)} · 丢帧 ${videoDrop}</b></div>`;
    }

    paint();
    document.body.appendChild(panel);
    place(perfPos ? perfPos.left : window.innerWidth - panel.offsetWidth - 24, perfPos ? perfPos.top : 84);
    bindPerfDrag(panel);
    panel.querySelector('.perf-float-close').addEventListener('click', closeDanmakuStats);

    S.session.danmakuStatsTimer = setInterval(() => {
      if (S.session.destroyed) {
        closeDanmakuStats();
        return;
      }
      paint();
    }, 1000);
  }
  function closeDanmakuStats() {
    clearInterval(S.session.danmakuStatsTimer);
    S.session.danmakuStatsTimer = 0;
    S.session.danmakuStatsPanel?.remove();
    S.session.danmakuStatsPanel = null;
  }
  /// 浮窗位置夹在视口内，窗口缩放后重新打开也不会露到屏幕外。
  function place(left, top) {
    const panel = S.session.danmakuStatsPanel;
    if (!panel) return;
    const maxLeft = Math.max(8, window.innerWidth - panel.offsetWidth - 8);
    const maxTop = Math.max(8, window.innerHeight - panel.offsetHeight - 8);
    perfPos = {
      left: Math.min(Math.max(8, left), maxLeft),
      top: Math.min(Math.max(8, top), maxTop),
    };
    panel.style.left = `${perfPos.left}px`;
    panel.style.top = `${perfPos.top}px`;
  }
  function bindPerfDrag(panel) {
    const head = panel.querySelector('.perf-float-head');
    head.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('button')) return;
      event.preventDefault();
      const rect = panel.getBoundingClientRect();
      const offsetX = event.clientX - rect.left;
      const offsetY = event.clientY - rect.top;
      head.classList.add('dragging');
      head.setPointerCapture(event.pointerId);
      const move = (moveEvent) => place(moveEvent.clientX - offsetX, moveEvent.clientY - offsetY);
      const stop = () => {
        head.classList.remove('dragging');
        head.removeEventListener('pointermove', move);
        head.removeEventListener('pointerup', stop);
        head.removeEventListener('pointercancel', stop);
      };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', stop);
      head.addEventListener('pointercancel', stop);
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
        // 同屏时 A 只有声音，这一项保留，菜单长度不随状态变化。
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
    const fit = objectFitFor(mode);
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
