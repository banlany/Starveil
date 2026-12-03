// chat-window：函数注册与初始化。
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

export function registerChatWindow(S) {
  function queueChatLine(message) {
    S.pendingChatLines.push(message);
    if (S.chatFlushHandle) return;
    S.chatFlushHandle = requestAnimationFrame(flushChatLines);
  }
  function trimMessages() {
    const cut = S.session.messages.length - MAX_MESSAGES + 2000;
    if (cut <= 0) return;
    S.session.messages.splice(0, cut);
    S.rowHeights.splice(0, cut);
    S.windowStart = Math.max(0, S.windowStart - cut);
    S.windowEnd = Math.max(0, S.windowEnd - cut);
  }
  function rowHeightAt(index) {
    const height = S.rowHeights[index];
    return height > 0 ? height : S.rowEstimate;
  }
  function offsetAt(index) {
    let sum = 0;
    const end = Math.min(index, S.session.messages.length);
    for (let i = 0; i < end; i += 1) sum += rowHeightAt(i);
    return sum;
  }
  function indexAtOffset(offset) {
    let sum = 0;
    const total = S.session.messages.length;
    for (let i = 0; i < total; i += 1) {
      const height = rowHeightAt(i);
      if (sum + height > offset) return i;
      sum += height;
    }
    return total;
  }
  function resetChatWindow() {
    S.rowHeights = [];
    S.windowStart = 0;
    S.windowEnd = 0;
    S.topSpacer = null;
    S.bottomSpacer = null;
    S.chatStick = true;
  }
  function measureChatRows(nodes, start) {
    if (!nodes.length) return;
    let sum = 0;
    for (let i = 0; i < nodes.length; i += 1) {
      const next = nodes[i + 1];
      // 相邻行的 offsetTop 差值自带间距；最后一行没有下一行，用自身高度补。
      const height = next ? next.offsetTop - nodes[i].offsetTop : nodes[i].offsetHeight + 2;
      if (height > 0) S.rowHeights[start + i] = height;
      sum += height;
    }
    S.rowEstimate = Math.max(14, Math.min(160, sum / nodes.length));
  }
  function paintChatWindow({ top = null, bottom = false } = {}) {
    const total = S.session.messages.length;
    if (!total) {
      resetChatWindow();
      S.chatPane.replaceChildren(S.placeholder(S.chatPlaceholderText(), 'danmaku'));
      return;
    }
    if (!S.topSpacer || !S.topSpacer.isConnected) {
      S.topSpacer = document.createElement('div');
      S.topSpacer.className = 'chat-spacer';
      S.bottomSpacer = document.createElement('div');
      S.bottomSpacer.className = 'chat-spacer';
    }
    const viewport = S.chatList.clientHeight || 480;
    S.paintedViewport = viewport;
    const contentTop = bottom ? Math.max(0, offsetAt(total) - viewport) : Math.max(0, top ?? S.chatList.scrollTop);
    let start = indexAtOffset(Math.max(0, contentTop - S.CHAT_BUFFER_PX));
    let end = start;
    let filled = 0;
    const span = viewport + S.CHAT_BUFFER_PX * 2;
    while (end < total && filled < span && end - start < S.CHAT_WINDOW_MAX) {
      filled += rowHeightAt(end);
      end += 1;
    }
    // 行太短时窗口可能不够长，往前多补一些，滚动条位置才稳。
    while (start > 0 && filled < span * 1.5 && end - start < S.CHAT_WINDOW_MAX) {
      start -= 1;
      filled += rowHeightAt(start);
    }
    const nodes = [];
    for (let i = start; i < end; i += 1) nodes.push(S.buildChatLine(S.session.messages[i]));
    S.topSpacer.style.height = `${offsetAt(start)}px`;
    S.bottomSpacer.style.height = `${Math.max(0, offsetAt(total) - offsetAt(end))}px`;
    S.chatPane.replaceChildren(S.topSpacer, ...nodes, S.bottomSpacer);
    S.windowStart = start;
    S.windowEnd = end;
    measureChatRows(nodes, start);
    if (bottom) S.chatStick = true;
    S.chatWindowLock = true;
    S.chatList.scrollTop = bottom ? S.chatList.scrollHeight : contentTop;
    requestAnimationFrame(() => {
      S.chatWindowLock = false;
    });
    S.updateChatToBottom();
  }
  function appendChatRows(batch) {
    const total = S.session.messages.length;
    if (!S.bottomSpacer || !S.bottomSpacer.isConnected) {
      paintChatWindow({ bottom: true });
      return;
    }
    if (!S.chatStick) {
      S.bottomSpacer.style.height = `${Math.max(0, offsetAt(total) - offsetAt(S.windowEnd))}px`;
      S.updateChatToBottom();
      return;
    }
    // 窗口没接到末尾，按最新位置重画。
    if (S.windowEnd < total - batch.length) {
      paintChatWindow({ bottom: true });
      return;
    }
    const nodes = batch.map(S.buildChatLine);
    const fragment = document.createDocumentFragment();
    for (const node of nodes) fragment.appendChild(node);
    S.chatPane.insertBefore(fragment, S.bottomSpacer);
    S.windowEnd = total;
    measureChatRows(nodes, total - batch.length);
    // 贴底时把冒头的旧行裁掉，窗口才不会一直长。
    while (S.windowEnd - S.windowStart > S.CHAT_WINDOW_MAX) {
      const first = S.topSpacer.nextElementSibling;
      if (!first || first === S.bottomSpacer) break;
      first.remove();
      S.windowStart += 1;
    }
    S.topSpacer.style.height = `${offsetAt(S.windowStart)}px`;
    S.bottomSpacer.style.height = `${Math.max(0, offsetAt(total) - offsetAt(S.windowEnd))}px`;
    S.chatList.scrollTop = S.chatList.scrollHeight;
    S.updateChatToBottom();
  }
  function flushChatLines() {
    S.chatFlushHandle = 0;
    if (!S.pendingChatLines.length) return;
    // 切换标签页时列表会重画，这批消息直接丢弃。
    if (S.session.tab !== 'chat') {
      S.pendingChatLines.length = 0;
      return;
    }
    // 每帧最多插入的行数，避免长任务掉帧。
    const batch = S.pendingChatLines.splice(0, S.CHAT_LINES_PER_FRAME);
    S.chatPane.querySelector('.chat-placeholder')?.remove();
    if (!S.windowEnd) paintChatWindow({ bottom: true });
    else appendChatRows(batch);
    if (S.pendingChatLines.length) S.chatFlushHandle = requestAnimationFrame(flushChatLines);
  }
  function cancelChatFlush() {
    if (S.chatFlushHandle) cancelAnimationFrame(S.chatFlushHandle);
    S.chatFlushHandle = 0;
    S.pendingChatLines.length = 0;
  }
  function onChatScroll() {
    if (S.session.tab !== 'chat' || !S.windowEnd) return;
    // 先按当前位置定跟随与否：程序贴底、滚轮拖到底都会在这里恢复跟随。
    S.chatStick = S.chatGapToBottom() < S.CHAT_PIN_GAP;
    if (S.chatWindowLock) return;
    const scrollTop = S.chatList.scrollTop;
    const viewport = S.chatList.clientHeight;
    const topOffset = offsetAt(S.windowStart);
    const bottomOffset = offsetAt(S.windowEnd);
    if (scrollTop > topOffset - S.CHAT_BUFFER_PX / 2 && scrollTop + viewport < bottomOffset + S.CHAT_BUFFER_PX / 2) {
      S.updateChatToBottom();
      return;
    }
    paintChatWindow({ top: scrollTop });
  }
  Object.assign(S, { queueChatLine, trimMessages, rowHeightAt, offsetAt, indexAtOffset, resetChatWindow, measureChatRows, paintChatWindow, appendChatRows, flushChatLines, cancelChatFlush, onChatScroll });
}

export function initChatWindow(S) {
  S.CHAT_LINES_PER_FRAME = 24;

  /// 聊天窗口：消息全留在 session.messages，DOM 只放视口附近的一段，
  /// 上下用占位块撑出滚动条长度，向上翻到哪儿就把窗口挪到哪儿。
  S.CHAT_BUFFER_PX = 800; // 视口上下各多留一屏
  S.CHAT_WINDOW_MAX = 320; // 窗口内行数上限

  /// 每条消息实测的占用高度（含间距）；没渲染过的按 rowEstimate 估。
  S.rowHeights = [];
  S.rowEstimate = 26;
  S.windowStart = 0;
  S.windowEnd = 0;
  S.topSpacer = null;
  S.bottomSpacer = null;
  // 程序自己改 scrollTop 期间不处理滚动事件，否则会反复重算窗口。
  S.chatWindowLock = false;
  // 是否跟随底部。由用户滚动与「回到底部」改写，不再逐条消息量距离：
  // 快速滚动或新消息插入时量到的距离偏大，会把跟随判成「用户在看历史」。
  S.chatStick = true;
  // 上次画窗口用的视口高度，尺寸没变时不必重画。
  S.paintedViewport = 0;

  /// 待上屏的聊天行：攒到下一帧一起插入，插入与滚动每帧只做一次。
  S.pendingChatLines = [];
  S.chatFlushHandle = 0;


  /// 消息超过上限时丢最早的一批，行高表跟着一起挪。


  /// 第 index 条之前的累计高度。

  /// 内容偏移 offset 落在第几条之前。


  /// 量一批行的实际占用高度，写回行高表并刷新估算值。

  /// 画窗口：bottom 为真时贴到底部，否则按 top（内容偏移）定位。

  /// 新消息上屏。用户在上面翻历史时只加高底部占位。



  /// 滚动到窗口边缘之外时把窗口挪过去，视口内的内容位置由锚点偏移保持不变。
  S.chatList.addEventListener('scroll', S.onChatScroll, { passive: true });

  // 聊天栏尺寸变化（收起后展开、缩放窗口、铺满）后按新视口重画窗口，
  // 否则窗口仍按旧视口铺的行数，露出的部分没有内容。
  S.chatResizeHandle = 0;
  S.chatResizeObserver = new ResizeObserver(() => {
    if (S.chatResizeHandle) return;
    S.chatResizeHandle = requestAnimationFrame(() => {
      S.chatResizeHandle = 0;
      if (S.session.tab !== 'chat' || !S.windowEnd) return;
      if (S.chatList.clientHeight === S.paintedViewport) return;
      if (S.chatStick) S.paintChatWindow({ bottom: true });
      else S.paintChatWindow({ top: S.chatList.scrollTop });
    });
  });
  S.chatResizeObserver.observe(S.chatList);

}
