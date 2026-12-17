// 舞台尺寸、聊天栏宽度与画质线路菜单。

import { IS_MOBILE } from '../core/platform.js';
import { state } from '../data/store/index.js';
import { escapeHtml, openMenu, showToast } from '../ui/components/index.js';
import * as cfg from './config.js';
const { QUALITY_KEY } = cfg;

export function registerLayout(S) {
  /// 舞台尺寸和控制条密度是一对：画面宽高变了，能塞下的按钮也跟着变。
  function applyStageSize() {
    if (!IS_MOBILE) return;
    // 剧场（CSS 全屏）里 stage 是 100vw/100vh，别让这里的像素值掺和进去。
    if (S.page.classList.contains('is-theater') || document.fullscreenElement) {
      S.page.classList.remove('stage-sized');
      return;
    }
    const vw = S.video.videoWidth || S.videoB.videoWidth || 0;
    const vh = S.video.videoHeight || S.videoB.videoHeight || 0;
    // 横屏手机不需要这套：那边是左右分栏，视频自然撑满。
    if (!vw || !vh || !S.portraitQuery.matches) {
      S.page.classList.remove('stage-sized');
      return;
    }
    const box = S.stage.parentElement;
    const boxW = box.clientWidth;
    const boxH = box.clientHeight;
    if (!boxW || !boxH) return;
    const reserve = S.session.chatCollapsed
      ? 0
      : Math.min(S.MOBILE_CHAT_RESERVE, Math.round(boxH * 0.35));
    const availH = Math.max(120, boxH - reserve);
    // 按宽度撑满时的高度 vs 剩余高度，谁小听谁的。
    const height = Math.min(boxW * (vh / vw), availH);
    S.page.classList.add('stage-sized');
    // 竖屏视频折叠后基本就是一整屏，贴顶比居中顺眼（居中会在额头上留一条黑）。
    S.page.classList.toggle('is-portrait-video', vh > vw);
    S.page.style.setProperty('--stage-h', `${Math.round(height)}px`);
  }
  function relayoutPlayer() {
    applyStageSize();
    S.applyControlDensity();
    S.renderScOverlay?.();
  }
  function setChatCollapsed(collapsed) {
    S.session.chatCollapsed = collapsed;
    if (collapsed) S.closeScSheet?.();
    S.chat.classList.toggle('hidden', collapsed);
    S.page.classList.toggle('chat-folded', collapsed);
    S.$('chat-expand').classList.toggle('hidden', !collapsed);
    if (!collapsed) S.renderChatTab();
    // 折叠/展开算一次操作，重排空闲定时器。
    S.wake();
    // 收起/展开聊天栏会改画面宽度（横屏与平板）或高度（竖屏），重新量一次。
    requestAnimationFrame(() => {
      relayoutPlayer();
      // 折叠后舞台占满一屏，弹幕的安全边距要重新算（避开顶栏与控制条）。
      S.applyDanmakuStyle();
    });
  }
  /// 窗口变窄时聊天栏不能把视频挤没，留至少 360px 给画面。
  function maxChatWidth() {
    return Math.max(S.MIN_CHAT_WIDTH, Math.min(S.MAX_CHAT_WIDTH, window.innerWidth - 360));
  }
  function applyChatWidth(width) {
    const clamped = Math.round(Math.min(maxChatWidth(), Math.max(S.MIN_CHAT_WIDTH, width)));
    S.page.style.setProperty('--chat-width', `${clamped}px`);
    return clamped;
  }
  function restoreChatWidth() {
    const saved = Number(localStorage.getItem(S.CHAT_WIDTH_KEY));
    if (!Number.isFinite(saved) || saved <= 0) return;
    applyChatWidth(saved);
  }
  function setupChatResizer() {
    const resizer = S.$('chat-resizer');
    if (!resizer) return;
    let dragging = false;
    let startX = 0;
    let startWidth = 0;

    const onMove = (event) => {
      if (!dragging) return;
      event.preventDefault();
      // 往左拖是加宽，往右拖是变窄。
      applyChatWidth(startWidth - (event.clientX - startX));
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove('is-dragging');
      document.body.classList.remove('is-resizing-chat');
      localStorage.setItem(S.CHAT_WIDTH_KEY, String(Math.round(S.chat.getBoundingClientRect().width)));
    };

    resizer.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging = true;
      startX = event.clientX;
      startWidth = S.chat.getBoundingClientRect().width;
      resizer.classList.add('is-dragging');
      document.body.classList.add('is-resizing-chat');
    });
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    // 离开直播间时摘掉全局监听。
    S.session.resizerCleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }
  function setHint(options) {
    if (!options) {
      S.hint.classList.add('hidden');
      return;
    }
    S.hint.classList.remove('hidden');
    S.hint.innerHTML = `${options.spinner ? '<span class="big-spinner"></span>' : ''}<span>${escapeHtml(options.text || '')}</span>${options.actions ? `<div class="hint-actions">${options.actions}</div>` : ''}`;
  }
  function formatDuration(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  function updateClock() {
    if (!S.clock) return;
    const startedAt = Number(S.session.detail?.live_start_time) > 0
      ? Number(S.session.detail.live_start_time) * 1000
      : S.session.playStartedAt;
    if (!startedAt) {
      S.clock.textContent = '--:--:--';
      S.clock.title = '直播时长';
      return;
    }
    S.clock.textContent = formatDuration(Date.now() - startedAt);
    S.clock.title = Number(S.session.detail?.live_start_time) > 0 ? '本场已直播时长' : '已观看时长';
  }
  function setQualityLabel() {
    const quality = S.session.qualities[S.session.qualityIndex];
    // 线路标签带上协议：用户能一眼看出当前是 FLV 还是 HLS，排查问题也省得猜。
    const line = S.session.lines[S.session.lineIndex];
    const suffix = line?.protocol === 'hls' ? ' · HLS' : '';
    // 只改文字，不动按钮里的箭头图标；文字单独一层才做得出省略号。
    S.$('ctrl-quality-label').textContent = quality || '清晰度';
    S.$('ctrl-line-label').textContent = `线路 ${S.session.lineIndex + 1}${suffix}`;
    // 档位文字变化后重新测量控制条宽度。
    S.applyControlDensity();
  }
  function showQualityMenu(anchor = S.$('ctrl-quality'), placement = 'top') {
    if (!S.session.qualities.length) return;
    openMenu(anchor, S.session.qualities.map((name, index) => ({
      label: name,
      active: index === S.session.qualityIndex,
      onClick: () => selectQuality(index),
    })), { align: 'end', placement });
  }
  function showLineMenu(anchor = S.$('ctrl-line'), placement = 'top') {
    if (S.session.lines.length <= 1) {
      showToast('当前只有一条线路');
      return;
    }
    openMenu(anchor, S.session.lines.map((line, index) => ({
      label: line.protocol === 'hls' ? `线路 ${index + 1} · HLS` : `线路 ${index + 1}`,
      // HLS 地址是平台 CDN 节点，对用户没有区分意义，不再列在右侧。
      value: line.protocol === 'hls' || line.url.includes('127.0.0.1') ? '' : shortHost(line.url),
      active: index === S.session.lineIndex,
      onClick: () => S.playLine(index),
    })), { align: 'end', placement });
  }
  function shortHost(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return '线路';
    }
  }
  function selectQuality(index) {
    S.session.qualityIndex = index;
    if (state.settings.player.rememberQuality) {
      localStorage.setItem(`${QUALITY_KEY}${S.session.platform}`, String(index));
    }
    setQualityLabel();
    S.refreshStream();
  }
  function pickDefaultQuality(platform, huyaDefault) {
    const fallback = platform === 'huya' && huyaDefault >= 0 ? huyaDefault : 0;
    const mode = state.settings.player?.defaultQuality || 'auto';
    const list = S.session.qualities;
    if (!list.length) return 0;
    if (mode === 'auto') return fallback;
    if (mode === 'highest') return 0;
    const keywords = {
      // 键名与设置页的 valueMap 保持一致（不能是纯数字，见那边的注释）。
      fullhd: ['1080', '超清', '蓝光', '原画'],
      hd: ['720', '高清'],
      sd: ['480', '标清', '流畅'],
      smooth: ['流畅', '极速', '标清'],
    }[mode];
    if (!keywords) return fallback;
    // 逐个按关键词匹配，避免「原画 4K」抢占更低优先级。
    for (const word of keywords) {
      const index = list.findIndex((name) => String(name).includes(word));
      if (index >= 0) return index;
    }
    return fallback;
  }
  Object.assign(S, { applyStageSize, relayoutPlayer, setChatCollapsed, maxChatWidth, applyChatWidth, restoreChatWidth, setupChatResizer, setHint, formatDuration, updateClock, setQualityLabel, showQualityMenu, showLineMenu, shortHost, selectQuality, pickDefaultQuality });
}

export function initLayout(S) {

  // ------------------------------------------------------------ 聊天栏宽度

  // 聊天栏宽度可以拖左边缘调整，记住上次的选择。
  S.CHAT_WIDTH_KEY = 'starveil.chatWidth.v1';
  S.MIN_CHAT_WIDTH = 240;
  S.MAX_CHAT_WIDTH = 560;

  // ------------------------------------------------------------ 播放器

}
