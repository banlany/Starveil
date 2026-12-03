// danmaku-source：函数注册与初始化。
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

export function registerDanmakuSource(S) {
  async function switchDanmakuSource(source, { force = false } = {}) {
    const next = source === 'b' ? 'b' : 'a';
    if (next === S.session.danmakuSource && !force) return;
    if (next === 'b' && !danmakuTarget('b')) {
      toast('B 没有可用的弹幕');
      return;
    }
    // 换一路等于换了个聊天频道：旧消息留着只会让人分不清是谁说的。
    S.session.messages = [];
    S.session.scMessages = [];
    S.resetChatWindow();
    S.cancelChatFlush();
    if (S.session.tab === 'chat' || S.session.tab === 'sc') S.renderChatTab();
    try {
      await api.stopDanmaku();
    } catch {
      /* 停不掉也没关系，start 会先把它停掉 */
    }
    await startDanmaku(next);
    S.renderDualPanel();
  }
  function applyDualOffset(next) {
    if (!S.dual.state.open) {
      toast('先载入 B');
      return;
    }
    const target = Math.max(
      -S.DUAL_OFFSET_MAX,
      Math.min(S.DUAL_OFFSET_MAX, Math.round((Number(next) || 0) * 10) / 10)
    );
    const wantA = target < 0 ? -target : 0;
    const wantB = target > 0 ? target : 0;
    // 差值为正 = 这一路要更慢 = 播放位置往后退；为负 = 追回一段。
    const deltaA = wantA - S.session.dualDelayA;
    const deltaB = wantB - S.session.dualDelayB;
    const movedA = deltaA ? seekInBuffer(S.video, -deltaA) : 0;
    const movedB = deltaB ? S.dual.seekBy(-deltaB) : 0;
    S.session.dualDelayA = Math.max(0, S.session.dualDelayA - movedA);
    S.session.dualDelayB = Math.max(0, S.session.dualDelayB - movedB);
    S.session.dualOffset = target;
    const achieved = Math.max(S.session.dualDelayA, S.session.dualDelayB);
    if (Math.abs(achieved - Math.abs(target)) > 0.8) {
      toast(`缓冲不够，只对齐到 ${achieved.toFixed(1)} 秒`, 'info', 3200);
    } else {
      toast(`已按 ${target.toFixed(1)} 秒对齐`, 'info', 1600);
    }
    S.renderDualPanel();
  }
  function renderDanmakuStatus() {
    const bar = S.$('chat-status');
    if (!bar) return;
    const status = S.session.danmakuStatus;
    if (!status) {
      bar.hidden = true;
      bar.className = 'chat-status';
      bar.replaceChildren();
      return;
    }
    const state = String(status.state || '');
    const reason = String(status.reason || '');
    bar.hidden = false;
    bar.className = `chat-status is-${state}`;
    bar.replaceChildren();

    const dot = document.createElement('span');
    dot.className = 'chat-status-dot';
    const text = document.createElement('span');
    text.className = 'chat-status-text';
    text.textContent = reason || '弹幕连接状态未知';
    bar.append(dot, text);

    if (state === 'failed') {
      const retry = document.createElement('button');
      retry.className = 'chat-status-action';
      retry.textContent = '重试';
      retry.addEventListener('click', () => {
        S.session.danmakuStatus = { state: 'connecting', reason: '正在重新连接弹幕服务器…' };
        renderDanmakuStatus();
        startDanmaku();
      });
      bar.appendChild(retry);
    } else if (state === 'unsupported') {
      // 平台不支持时给个出口，别让用户对着空白聊天框猜。
      const open = document.createElement('button');
      open.className = 'chat-status-action';
      open.textContent = '看网页弹幕';
      open.addEventListener('click', () => S.openExternal(S.session.detail?.url || roomUrl(S.session.platform, S.session.roomId)));
      bar.appendChild(open);
    }

    if (S.statusHideTimer) {
      clearTimeout(S.statusHideTimer);
      S.statusHideTimer = 0;
    }
    if (state === 'connected') {
      S.statusHideTimer = setTimeout(() => {
        if (S.session.destroyed || S.session.danmakuStatus?.state !== 'connected') return;
        bar.hidden = true;
      }, 4000);
    }
    // 占位文案需接住「已连接」状态。
    S.refreshChatPlaceholder();
  }
  async function prepareDanmakuSignature(platform, detail) {
    if (platform !== 'douyin') return {};
    // RoomExtra 序列化为 `{ Douyin: { room_id } }`，同时兼容已摊平的形状。
    const extra = detail?.extra || {};
    const roomInnerId = extra?.Douyin?.room_id || extra?.room_id || '';
    if (!roomInnerId) {
      // 未开播的抖音房间往往还没下发 19 位房间号，签名算不出来。
      throw new Error('没拿到抖音房间号（未开播时连不了弹幕），开播后重进试试');
    }
    const { signature, userId } = await signDouyinDanmaku(roomInnerId);
    return { signature, userId };
  }
  function danmakuTarget(source) {
    if (source === 'b') {
      const other = S.dual.state;
      if (!other.open || !other.key) return null;
      return { key: other.key, platform: other.platform, detail: other.detail };
    }
    if (!S.session.key) return null;
    return { key: S.session.key, platform: S.session.platform, detail: S.session.detail };
  }
  async function startDanmaku(source = S.session.danmakuSource) {
    const request = ++S.danmakuRequest;
    S.session.danmakuSource = source === 'b' ? 'b' : 'a';
    const target = danmakuTarget(S.session.danmakuSource);
    if (!target) {
      S.session.danmakuStatus = { state: 'failed', reason: 'B 没有可用的弹幕连接' };
      renderDanmakuStatus();
      return;
    }
    S.session.danmakuStatus = { state: 'connecting', reason: '正在连接弹幕服务器…' };
    renderDanmakuStatus();
    // 重试时会再进这里：先把上一轮的监听摘掉，否则每重试一次就多一份监听。
    if (typeof state.unlistenDanmaku === 'function') state.unlistenDanmaku();
    if (typeof state.unlistenDanmakuStatus === 'function') state.unlistenDanmakuStatus();
    state.unlistenDanmaku = null;
    state.unlistenDanmakuStatus = null;
    // 先挂监听再连接，避免错过立即推送的状态。
    const unlistenStatus = await api.onDanmakuStatus((status) => {
      if (S.session.destroyed) return;
      S.session.danmakuStatus = { state: String(status?.state || ''), reason: String(status?.reason || '') };
      renderDanmakuStatus();
    });
    if (S.session.destroyed || request !== S.danmakuRequest) {
      unlistenStatus?.();
      return;
    }
    const unlisten = await api.onDanmaku((message) => {
      if (!S.session.destroyed) S.pushMessage(message, target.platform);
    });
    if (S.session.destroyed || request !== S.danmakuRequest) {
      unlisten?.();
      unlistenStatus?.();
      return;
    }
    state.unlistenDanmaku = unlisten;
    state.unlistenDanmakuStatus = unlistenStatus;
    try {
      const options = await prepareDanmakuSignature(target.platform, target.detail);
      if (S.session.destroyed || request !== S.danmakuRequest) return;
      await api.startDanmaku(target.key, options);
      // 状态由后端事件驱动，连接成功不写入聊天记录。
    } catch (error) {
      if (S.session.destroyed) return;
      S.session.danmakuStatus = { state: 'failed', reason: `弹幕连接失败：${error}` };
      renderDanmakuStatus();
    }
  }
  Object.assign(S, { switchDanmakuSource, applyDualOffset, renderDanmakuStatus, prepareDanmakuSignature, danmakuTarget, startDanmaku });
}

export function initDanmakuSource(S) {
  /// `force` 用于 B 换了房间但来源没变的情况，此时必须重连到新的 key。

  /// 时间偏移：正数让 B 慢，负数让 A 慢；按差值相对 seek 并记录实际位移。

  // ------------------------------------------------------------ 数据连接

  // ------------------------------------------------------------ 弹幕状态

  /// 聊天栏顶部的弹幕连接状态横幅。
  S.statusHideTimer = 0;

  /// 抖音需要先算握手签名，其余平台直接连。

  /// 当前弹幕该连哪一路：key / 平台 / 详情都由此取。

  // 监听注册是异步的：连续切源时只让最后一次落地，否则会留下两份监听。
  S.danmakuRequest = 0;

  /// source 为 'a' / 'b'；后端只有一个弹幕槽位，切换即重连。

}
