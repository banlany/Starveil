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
    if (!S.windowEnd) return;
    if (cut > S.windowStart) {
      // 窗口头部的行被裁掉：整窗作废，下一次重画。
      S.windowStart = 0;
      S.windowEnd = 0;
      S.topSpacer = null;
      S.bottomSpacer = null;
      if (S.session.tab === 'chat') S.chatPane.replaceChildren();
      return;
    }
    S.windowStart -= cut;
    S.windowEnd -= cut;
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
  function anchorAt(scrollTop) {
    const total = S.session.messages.length;
    if (!total) return null;
    const index = Math.max(0, Math.min(total - 1, indexAtOffset(scrollTop)));
    return { index, delta: Math.max(0, scrollTop - offsetAt(index)) };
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
  function measureChatRows(nodes, start, width) {
    // 聊天栏隐藏时宽度为 0，文字逐字换行量出的行高没有意义。
    if (!width) return;
    for (let i = 0; i < nodes.length; i += 1) {
      const next = nodes[i + 1];
      // 相邻行的 offsetTop 差值自带间距；最后一行没有下一行，用自身高度补。
      const height = next ? next.offsetTop - nodes[i].offsetTop : nodes[i].offsetHeight + 2;
      if (height > 0) setRowHeight(start + i, height);
    }
  }
  function ensureSpacers() {
    if (!S.topSpacer || !S.topSpacer.isConnected) {
      S.topSpacer = document.createElement('div');
      S.topSpacer.className = 'chat-spacer';
      S.bottomSpacer = document.createElement('div');
      S.bottomSpacer.className = 'chat-spacer';
    }
  }
  /// 当前窗口内的行节点：数量与窗口范围对不上时返回空，交给整窗重画。
  function currentWindowNodes() {
    if (!S.topSpacer?.isConnected || !S.bottomSpacer?.isConnected) return null;
    if (S.topSpacer.parentElement !== S.chatPane || S.bottomSpacer.parentElement !== S.chatPane) return null;
    const nodes = [];
    for (let node = S.topSpacer.nextElementSibling; node && node !== S.bottomSpacer; node = node.nextElementSibling) {
      nodes.push(node);
    }
    return nodes.length === S.windowEnd - S.windowStart ? nodes : null;
  }
  function appendWindowRow(index) {
    return S.buildChatLine(S.session.messages[index]);
  }
  function paintChatWindow({ top = null, bottom = false, anchor = null } = {}) {
    const total = S.session.messages.length;
    if (!total) {
      resetChatWindow();
      S.chatPane.replaceChildren(S.placeholder(S.chatPlaceholderText(), 'danmaku'));
      return;
    }
    const width = S.chatList.clientWidth;
    if (!width) return;
    const viewport = S.chatList.clientHeight || 480;
    let contentTop;
    let anchorPoint = anchor;
    if (bottom) {
      contentTop = Math.max(0, offsetAt(total) - viewport);
    } else if (anchorPoint) {
      const index = Math.max(0, Math.min(total - 1, anchorPoint.index));
      contentTop = Math.max(0, offsetAt(index) + anchorPoint.delta);
    } else {
      contentTop = Math.max(0, top ?? S.chatList.scrollTop);
    }
    if (!bottom && !anchorPoint) anchorPoint = anchorAt(contentTop);
    const buffer = Math.max(S.CHAT_BUFFER_PX, viewport * 2);
    let start = Math.min(total, indexAtOffset(Math.max(0, contentTop - buffer)));
    let end = start;
    let filled = 0;
    const span = viewport + buffer * 2;
    while (end < total && filled < span && end - start < S.CHAT_WINDOW_MAX) {
      filled += rowHeightAt(end);
      end += 1;
    }
    // 行太短时窗口可能不够长，往前多补一些，滚动条位置才稳。
    while (start > 0 && filled < span * 1.5 && end - start < S.CHAT_WINDOW_MAX) {
      start -= 1;
      filled += rowHeightAt(start);
    }
    const existing = currentWindowNodes();
    const oldStart = S.windowStart;
    ensureSpacers();
    const nodes = new Array(end - start);
    let reuseStart = 0;
    let reuseEnd = 0;
    if (existing) {
      reuseStart = Math.max(start, oldStart);
      reuseEnd = Math.min(end, S.windowEnd);
    }
    if (existing && reuseEnd > reuseStart) {
      for (let i = reuseStart; i < reuseEnd; i += 1) nodes[i - start] = existing[i - oldStart];
      for (let i = start; i < end; i += 1) {
        if (!nodes[i - start]) nodes[i - start] = appendWindowRow(i);
      }
      // 只摘掉移出窗口的节点，留在窗口里的节点原位复用，不重建、不闪图。
      for (let k = 0; k < existing.length; k += 1) {
        const index = oldStart + k;
        if (index < reuseStart || index >= reuseEnd) existing[k].remove();
      }
      const firstKept = existing[reuseStart - oldStart];
      if (start < reuseStart) {
        const fragment = document.createDocumentFragment();
        for (let i = start; i < reuseStart; i += 1) fragment.appendChild(nodes[i - start]);
        S.chatPane.insertBefore(fragment, firstKept);
      }
      if (reuseEnd < end) {
        const fragment = document.createDocumentFragment();
        for (let i = reuseEnd; i < end; i += 1) fragment.appendChild(nodes[i - start]);
        S.chatPane.insertBefore(fragment, S.bottomSpacer);
      }
    } else {
      for (let i = start; i < end; i += 1) nodes[i - start] = appendWindowRow(i);
      S.chatPane.replaceChildren(S.topSpacer, ...nodes, S.bottomSpacer);
    }
    S.windowStart = start;
    S.windowEnd = end;
    // 先测量并修正行高，再按同一套偏移写占位块，视口位置才和滚动模型一致。
    measureChatRows(nodes, start, width);
    S.topSpacer.style.height = `${offsetAt(start)}px`;
    S.bottomSpacer.style.height = `${Math.max(0, offsetAt(total) - offsetAt(end))}px`;
    S.paintedViewport = viewport;
    S.paintedWidth = width;
    if (bottom) S.chatStick = true;
    S.chatWindowLock = true;
    if (bottom) {
      S.chatList.scrollTop = S.chatList.scrollHeight;
    } else if (anchorPoint) {
      const index = Math.max(0, Math.min(total - 1, anchorPoint.index));
      const delta = Math.max(0, Math.min(anchorPoint.delta, Math.max(0, rowHeightAt(index) - 1)));
      S.chatList.scrollTop = Math.max(0, offsetAt(index) + delta);
    } else {
      S.chatList.scrollTop = contentTop;
    }
    requestAnimationFrame(() => {
      S.chatWindowLock = false;
      // 加锁期间用户拖动滚动条可能直接跳到已渲染窗口外，解锁后补一次校验。
      S.onChatScroll();
    });
    S.updateChatToBottom();
  }
  function appendChatRows(batch) {
    const total = S.session.messages.length;
    if (!S.chatList.clientWidth) return;
    if (!S.bottomSpacer || !S.bottomSpacer.isConnected) {
      paintChatWindow(S.chatStick ? { bottom: true } : { top: 0 });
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
    const start = total - nodes.length;
    S.windowEnd = total;
    ensureRowOffsets();
    measureChatRows(nodes, start, S.chatList.clientWidth);
    // 贴底时把冒头的旧行裁掉，窗口才不会一直长。
    while (S.windowEnd - S.windowStart > S.CHAT_WINDOW_MAX) {
      const first = S.topSpacer.nextElementSibling;
      if (!first || first === S.bottomSpacer) break;
      first.remove();
      S.windowStart += 1;
    }
    S.topSpacer.style.height = `${offsetAt(S.windowStart)}px`;
    S.bottomSpacer.style.height = `${Math.max(0, offsetAt(total) - offsetAt(S.windowEnd))}px`;
    S.paintedWidth = S.chatList.clientWidth;
    S.chatList.scrollTop = S.chatList.scrollHeight;
    S.updateChatToBottom();
  }
  function flushChatLines() {
    S.chatFlushHandle = 0;
    if (!S.pendingChatLines.length) return;
    // 切换标签页或聊天栏收起期间不画；消息已在 session 里，重画时一并补齐。
    if (S.session.tab !== 'chat' || !S.chatList.clientWidth) {
      S.pendingChatLines.length = 0;
      return;
    }
    // 每帧最多插入的行数，避免长任务掉帧。
    const batch = S.pendingChatLines.splice(0, S.CHAT_LINES_PER_FRAME);
    S.chatPane.querySelector('.chat-placeholder, .chat-skeleton')?.remove();
    if (!S.windowEnd) paintChatWindow(S.chatStick ? { bottom: true } : { top: 0 });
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
    const total = S.session.messages.length;
    // 只有视口整体落在已渲染行内且离窗口边缘还有余量才不重画；
    // 视口一旦进入占位块区域就会露出空白，所以边界判断必须看视口本身而不是写 scrollTop。
    const margin = S.CHAT_SCROLL_MARGIN;
    const coveredTop = S.windowStart === 0 || scrollTop - topOffset >= margin;
    const coveredBottom = S.windowEnd === total || bottomOffset - (scrollTop + viewport) >= margin;
    if (coveredTop && coveredBottom) {
      S.updateChatToBottom();
      return;
    }
    paintChatWindow({ top: scrollTop });
  }
  /// 聊天栏宽度变化后文字折行会变，旧行高作废并按当前可见行定位。
  function resizeChatWindow() {
    if (S.session.tab !== 'chat' || !S.chatList.clientWidth) return;
    if (!S.session.messages.length) return;
    if (!S.windowEnd || !S.topSpacer?.isConnected) {
      paintChatWindow(S.chatStick ? { bottom: true } : { top: 0 });
      return;
    }
    const width = S.chatList.clientWidth;
    const widthChanged = S.paintedWidth !== width;
    if (!widthChanged && S.paintedViewport === S.chatList.clientHeight) return;
    if (!widthChanged) {
      paintChatWindow(S.chatStick ? { bottom: true } : { top: S.chatList.scrollTop });
      return;
    }
    const anchor = S.chatStick ? null : anchorAt(S.chatList.scrollTop);
    S.rowHeights = [];
    S.rowOffsets = null;
    S.rowOffsetsDirty = true;
    paintChatWindow(anchor ? { anchor } : { bottom: true });
  }
  Object.assign(S, { queueChatLine, trimMessages, rowHeightAt, offsetAt, indexAtOffset, resetChatWindow, measureChatRows, paintChatWindow, appendChatRows, flushChatLines, cancelChatFlush, onChatScroll, resizeChatWindow });
}

export function initChatWindow(S) {
  S.CHAT_LINES_PER_FRAME = 24;

  /// 上下用占位块撑出滚动条长度，向上翻到哪儿就把窗口挪到哪儿。
  S.CHAT_BUFFER_PX = 1200; // 视口上下各多留一段，滚动时提前备好行
  S.CHAT_SCROLL_MARGIN = 160; // 视口离已渲染行边缘不足这么多就提前换窗
  S.CHAT_WINDOW_MAX = 480; // 窗口内行数上限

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
  // 上次画窗口用的视口高度与宽度，尺寸没变时不必重画。
  S.paintedViewport = 0;
  S.paintedWidth = 0;

  /// 待上屏的聊天行：攒到下一帧一起插入，插入与滚动每帧只做一次。
  S.pendingChatLines = [];
  S.chatFlushHandle = 0;

  /// 滚动到窗口边缘之外时把窗口挪过去，视口内的内容位置由锚点偏移保持不变。
  S.chatList.addEventListener('scroll', S.onChatScroll, { passive: true });

  // 聊天栏尺寸变化（收起后展开、缩放窗口、铺满、拖宽）后按新视口重画窗口。
  S.chatResizeHandle = 0;
  S.chatResizeObserver = new ResizeObserver(() => {
    if (S.chatResizeHandle) return;
    S.chatResizeHandle = requestAnimationFrame(() => {
      S.chatResizeHandle = 0;
      S.resizeChatWindow();
    });
  });
  S.chatResizeObserver.observe(S.chatList);

}
