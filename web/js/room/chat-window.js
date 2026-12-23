// 聊天列表的虚拟窗口。

import * as cfg from './config.js';

const { messageLimit } = cfg;

export function registerChatWindow(S) {
  function queueChatLine(message) {
    S.pendingChatLines.push(message);
    if (S.chatFlushHandle) return;
    S.chatFlushHandle = requestAnimationFrame(flushChatLines);
  }
  function trimMessages() {
    const limit = messageLimit();
    // 成批裁剪：逐条 shift 会连行高表一起错位；批量不超过上限的一半。
    const cut = S.session.messages.length - limit + Math.min(2000, Math.floor(limit / 2));
    if (cut <= 0) return;
    S.session.messages.splice(0, cut);
    S.rowHeights.splice(0, cut);
    S.rowOffsetsDirty = true;
    S.windowStart = Math.max(0, S.windowStart - cut);
    S.windowEnd = Math.max(0, S.windowEnd - cut);
  }
  function rowHeightAt(index) {
    const height = S.rowHeights[index];
    return height > 0 ? height : S.rowEstimate;
  }
  /// 前缀和表：滚动与刷屏时每帧要问好几次偏移，逐次从头累加是 O(n)。
  /// 行高实测或行数变化时置脏，下次查询整表重建；只在末尾追加新消息时就地接着累加。
  function ensureRowOffsets() {
    const total = S.session.messages.length;
    let offsets = S.rowOffsets;
    if (S.rowOffsetsDirty || !offsets || offsets.length > total + 1) {
      offsets = new Array(total + 1);
      offsets[0] = 0;
      for (let i = 0; i < total; i += 1) offsets[i + 1] = offsets[i] + rowHeightAt(i);
      S.rowOffsets = offsets;
      S.rowOffsetsDirty = false;
      return offsets;
    }
    for (let i = offsets.length; i <= total; i += 1) {
      offsets.push(offsets[i - 1] + rowHeightAt(i - 1));
    }
    return offsets;
  }
  function offsetAt(index) {
    const offsets = ensureRowOffsets();
    const end = Math.max(0, Math.min(index, offsets.length - 1));
    return offsets[end];
  }
  function indexAtOffset(offset) {
    const offsets = ensureRowOffsets();
    const total = offsets.length - 1;
    if (!(offset > 0)) return 0;
    if (offset >= offsets[total]) return total;
    // 找第一行「行尾在本偏移之后」的行；行高恒为正，前缀和单调递增。
    let lo = 0;
    let hi = total;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid + 1] > offset) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }
  function resetChatWindow() {
    S.rowHeights = [];
    S.rowOffsets = null;
    S.rowOffsetsDirty = true;
    S.windowStart = 0;
    S.windowEnd = 0;
    S.topSpacer = null;
    S.bottomSpacer = null;
    S.chatStick = true;
  }
  /// 更新一行实测高度；未测行统一按固定估算，避免一次测量改动全部未渲染行的偏移。
  function setRowHeight(index, height) {
    const prev = S.rowHeights[index] || S.rowEstimate;
    if (prev === height) return;
    S.rowHeights[index] = height;
    const offsets = S.rowOffsets;
    if (S.rowOffsetsDirty || !offsets || index + 1 >= offsets.length) {
      S.rowOffsetsDirty = true;
      return;
    }
    const delta = height - prev;
    for (let i = index + 1; i < offsets.length; i += 1) offsets[i] += delta;
  }
  function measureChatRows(nodes, start) {
    for (let i = 0; i < nodes.length; i += 1) {
      const next = nodes[i + 1];
      // 相邻行的 offsetTop 差值自带间距；最后一行没有下一行，用自身高度补。
      const height = next ? next.offsetTop - nodes[i].offsetTop : nodes[i].offsetHeight + 2;
      if (height > 0) setRowHeight(start + i, height);
    }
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
    S.chatPane.replaceChildren(S.topSpacer, ...nodes, S.bottomSpacer);
    S.windowStart = start;
    S.windowEnd = end;
    // 先测量并修正行高，再按同一套偏移写占位块，视口位置才和滚动模型一致。
    measureChatRows(nodes, start);
    S.topSpacer.style.height = `${offsetAt(start)}px`;
    S.bottomSpacer.style.height = `${Math.max(0, offsetAt(total) - offsetAt(end))}px`;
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
    ensureRowOffsets();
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
    S.chatPane.querySelector('.chat-placeholder, .chat-skeleton')?.remove();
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
    // 程序写 scrollTop 期间布局尚未稳定，不拿中间态改跟随状态。
    if (S.chatWindowLock) return;
    // 先按当前位置定跟随与否：滚轮拖到底会在这里恢复跟随。
    S.chatStick = S.chatGapToBottom() < S.CHAT_PIN_GAP;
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

  /// 上下用占位块撑出滚动条长度，向上翻到哪儿就把窗口挪到哪儿。
  S.CHAT_BUFFER_PX = 800; // 视口上下各多留一屏
  S.CHAT_WINDOW_MAX = 320; // 窗口内行数上限

  /// 每条消息实测的占用高度（含间距）；没渲染过的统一按 rowEstimate 估。
  S.rowHeights = [];
  S.rowOffsets = null;
  S.rowOffsetsDirty = true;
  S.rowEstimate = 26;
  S.windowStart = 0;
  S.windowEnd = 0;
  S.topSpacer = null;
  S.bottomSpacer = null;
  // 程序修改 scrollTop 期间忽略滚动事件。
  S.chatWindowLock = false;
  // 是否跟随底部。由用户滚动与「回到底部」改写，不再逐条消息量距离：
  // 快速滚动或新消息插入时量到的距离偏大，会把跟随判成「用户在看历史」。
  S.chatStick = true;
  // 上次画窗口用的视口高度，尺寸没变时不必重画。
  S.paintedViewport = 0;

  /// 待上屏的聊天行：攒到下一帧一起插入，插入与滚动每帧只做一次。
  S.pendingChatLines = [];
  S.chatFlushHandle = 0;

  /// 滚动到窗口边缘之外时把窗口挪过去，视口内的内容位置由锚点偏移保持不变。
  S.chatList.addEventListener('scroll', S.onChatScroll, { passive: true });

  // 聊天栏尺寸变化（收起后展开、缩放窗口、铺满）后按新视口重画窗口。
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
