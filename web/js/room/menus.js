// 控制条与房间头部的弹出菜单。
import { api, formatOnline, roomUrl } from '../data/api/index.js';
import { BUFFER_PRESETS } from '../player/buffer.js';
import { PLATFORM_META } from '../ui/icons.js';
import { IS_MOBILE } from '../core/platform.js';
import { saveSettings, state } from '../data/store/index.js';
import { escapeHtml, openMenu, openModal, showToast } from '../ui/components/index.js';
import * as cfg from './config.js';
const { SCALE_MODES, objectFitFor } = cfg;

export function registerMenus(S) {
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
    // 多路画面：每路提供单独开窗（桌面端）。
    if (!IS_MOBILE) {
      for (const stream of S.session.streams || []) {
        items.push({
          label: stream.label || `画面 ${stream.index + 1}`,
          icon: 'dual',
          value: '单独开窗',
          onClick: () => openStreamWindow(stream),
        });
      }
    }
    if (IS_MOBILE) {
      items.push({ label: '小窗播放', icon: 'screen', onClick: S.togglePip });
    }
    items.push({ separator: true });
    items.push(
      { label: '刷新直播流', icon: 'refresh', onClick: () => S.manualRefreshStream() },
      { label: '在浏览器打开', icon: 'link', onClick: () => S.openExternal(S.session.detail?.url || roomUrl(S.session.platform, S.session.roomId)) },
      { label: '复制直播间链接', icon: 'copy', onClick: S.copyRoomLink },
      { separator: true },
      { label: '房间信息', icon: 'info', onClick: showRoomInfo },
      { label: '播放统计', icon: 'stats', onClick: S.showPlaybackStats },
      { label: '弹幕性能', icon: 'perf', onClick: S.showDanmakuStats },
    );
    openMenu(anchor, items);
  }
  async function openStreamWindow(stream) {
    try {
      await api.openPlayerWindow(S.session.key, stream.index, stream.default_quality || 0);
    } catch (error) {
      showToast(`打开画面窗口失败：${error}`, 'error');
    }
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
      title: '弹幕与聊天区设置',
      subtitle: '弹幕 / 屏蔽 / 聊天区',
      width: 420,
      body,
    });
    S.renderChatSettings(body);
  }
  function openQuickSettings() {
    openMenu(S.$('ctrl-settings'), [
      {
        label: '弹幕与聊天区设置',
        icon: 'sliders',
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
        value: () => SCALE_MODES.find(([value]) => value === state.settings.player.scaleMode)?.[1] || '适应',
        onClick: showScaleMenu,
      },
      {
        label: '播放缓冲',
        icon: 'buffer',
        value: () => BUFFER_PRESETS[state.settings.player.buffer]?.label || '标准',
        onClick: showBufferMenu,
      },
      {
        label: '立即同步',
        icon: 'sync',
        value: () => (S.session.playerReady ? `落后 ${S.bufferedAhead().toFixed(1)} 秒` : '未播放'),
        onClick: S.syncToLiveEdge,
      },
      {
        label: '只播放音频',
        icon: 'volume',
        // 同屏时 A 只有声音，这一项保留，菜单长度不随状态变化。
        value: () => (S.session.audioOnlyUser ? '开启' : '关闭'),
        active: S.session.audioOnlyUser,
        onClick: () => S.setAudioOnlyByUser(!S.session.audioOnlyUser),
      },
      {
        label: '延迟播放',
        icon: 'delay',
        value: () => (Number(S.session.delaySec) > 0 ? `${Number(S.session.delaySec).toFixed(1)} 秒` : '关闭'),
        onClick: S.openDelayPanel,
      },
      {
        label: '同屏播放',
        icon: 'dual',
        // B 的名字做值：一眼看出现在台前是谁，不用再点进去确认。
        value: () => (S.dual.state.open ? shortDualTitle(S.dual.state.title) : '关闭'),
        onClick: S.openDualPanel,
      },
    ], { align: 'end', placement: 'top', live: true });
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
          showToast(`播放缓冲：${preset.label}`, 'info', 2000);
        },
      })),
      { align: 'end', placement: 'top' }
    );
  }
  Object.assign(S, { showMoreMenu, showRoomInfo, openDanmakuSettingsModal, openQuickSettings, shortDualTitle, applyScaleMode, showScaleMenu, showBufferMenu });
}
