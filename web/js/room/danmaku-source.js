// 弹幕连接、来源切换与消息解析。
import { api, roomUrl } from '../data/api/index.js';
import { signDouyinDanmaku } from '../data/douyin-sign-bridge.js';
import { seekInBuffer } from '../player/dual-player.js';
import { state } from '../data/store/index.js';
import { motionDelay } from '../core/motion.js';
import { showToast } from '../ui/components/index.js';

const STATUS_STATES = ['connecting', 'connected', 'failed', 'unsupported'];

export function registerDanmakuSource(S) {
  let statusParts = null;
  function ensureStatusParts(bar) {
    if (statusParts?.bar === bar) return statusParts;
    const dot = document.createElement('span');
    dot.className = 'chat-status-dot';
    const text = document.createElement('span');
    text.className = 'chat-status-text';
    const retry = document.createElement('button');
    retry.className = 'chat-status-action';
    retry.textContent = '重试';
    retry.hidden = true;
    retry.addEventListener('click', () => {
      S.session.danmakuStatus = { state: 'connecting', reason: '正在重新连接弹幕服务器…' };
      renderDanmakuStatus();
      startDanmaku();
    });
    const external = document.createElement('button');
    external.className = 'chat-status-action';
    external.textContent = '看网页弹幕';
    external.hidden = true;
    external.addEventListener('click', () => {
      S.openExternal(S.session.detail?.url || roomUrl(S.session.platform, S.session.roomId));
    });
    bar.replaceChildren(dot, text, retry, external);
    bar.addEventListener('animationend', () => bar.classList.remove('is-entering'));
    statusParts = { bar, dot, text, retry, external };
    return statusParts;
  }
  function showStatusBar(bar) {
    clearTimeout(S.statusFadeTimer);
    S.statusFadeTimer = 0;
    const wasHidden = bar.hidden;
    bar.hidden = false;
    bar.classList.remove('is-leaving');
    if (!wasHidden) return;
    bar.classList.remove('is-entering');
    bar.classList.add('is-entering');
  }
  function hideStatusBar(bar, immediate = false) {
    if (bar.hidden) return;
    clearTimeout(S.statusFadeTimer);
    S.statusFadeTimer = 0;
    if (immediate) {
      bar.hidden = true;
      bar.classList.remove('is-leaving', 'is-entering');
      return;
    }
    bar.classList.add('is-leaving');
    const finish = () => {
      S.statusFadeTimer = 0;
      if (!bar.classList.contains('is-leaving')) return;
      bar.hidden = true;
      bar.classList.remove('is-leaving');
    };
    const exit = motionDelay(100);
    if (exit) S.statusFadeTimer = setTimeout(finish, exit);
    else finish();
  }
  async function switchDanmakuSource(source, { force = false } = {}) {
    const next = source === 'b' ? 'b' : 'a';
    if (next === S.session.danmakuSource && !force) return;
    if (next === 'b' && !danmakuTarget('b')) {
      showToast('B 没有可用的弹幕');
      return;
    }
    // 换路时清空旧消息：两路不属于同一个聊天频道。
    S.session.messages = [];
    S.session.scMessages = [];
    S.session.scFloats = [];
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
  /// 时间偏移：正数让 B 慢，负数让 A 慢；按差值相对 seek 并记录实际位移。
  function applyDualOffset(next) {
    if (!S.dual.state.open) {
      showToast('先载入 B');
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
      showToast(`缓冲不够，只对齐到 ${achieved.toFixed(1)} 秒`, 'info', 3200);
    } else {
      showToast(`已按 ${target.toFixed(1)} 秒对齐`, 'info', 1600);
    }
    S.renderDualPanel();
  }
  function renderDanmakuStatus() {
    const bar = S.$('chat-status');
    if (!bar) return;
    const status = S.session.danmakuStatus;
    if (!status) {
      if (S.statusHideTimer) {
        clearTimeout(S.statusHideTimer);
        S.statusHideTimer = 0;
      }
      hideStatusBar(bar, true);
      bar.className = 'chat-status';
      bar.replaceChildren();
      statusParts = null;
      return;
    }
    const state = String(status.state || '');
    const reason = String(status.reason || '');
    const parts = ensureStatusParts(bar);
    showStatusBar(bar);
    for (const name of STATUS_STATES) bar.classList.toggle(`is-${name}`, name === state);
    const label = reason || '弹幕连接状态未知';
    if (parts.text.textContent !== label) parts.text.textContent = label;
    parts.retry.hidden = state !== 'failed';
    parts.external.hidden = state !== 'unsupported';

    if (S.statusHideTimer) {
      clearTimeout(S.statusHideTimer);
      S.statusHideTimer = 0;
    }
    if (state === 'connected') {
      S.statusHideTimer = setTimeout(() => {
        S.statusHideTimer = 0;
        if (S.session.destroyed || S.session.danmakuStatus?.state !== 'connected') return;
        hideStatusBar(bar);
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
  /// 当前弹幕该连哪一路：key / 平台 / 详情都由此取。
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
    // 重试会再次进入这里，先摘掉上一轮的监听。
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

  // ------------------------------------------------------------ 数据连接

  // ------------------------------------------------------------ 弹幕状态

  /// 聊天栏顶部的弹幕连接状态横幅。
  S.statusHideTimer = 0;
  S.statusFadeTimer = 0;

  // 监听注册是异步的，连续切源时只让最后一次落地。
  S.danmakuRequest = 0;

}
