// 聊天区的四个页签：绘制、翻页滑动与回到底部。
import { icon } from '../../ui/icons.js';
import { avatarHtml, bindImageFallback, escapeHtml } from '../../ui/components/index.js';
import { createSegGroup } from '../../ui/controls/index.js';
import { currentMotion, motionDelay } from '../../core/motion.js';
import { settleTransform, swipeSettleMs } from '../../ui/swipe.js';

export function registerChatView(S) {
  /// 翻页预览用的聊天快照：只画末尾一屏，不改主层、窗口状态与滚动位置。
  /// 聊天页签之外时聊天行的 DOM 已经被别的页签覆盖，滑过去要自己造这段。
  function buildChatSnapshot(target) {
    if (!S.session.messages.length) {
      target.replaceChildren(S.placeholder(S.chatPlaceholderText(), 'danmaku'));
      return;
    }
    const viewport = S.chatList.clientHeight || 480;
    let start = S.session.messages.length;
    let filled = 0;
    while (start > 0 && filled < viewport) {
      start -= 1;
      filled += S.rowHeightAt(start);
    }
    target.classList.add('chat-pane-snapshot');
    target.replaceChildren(
      ...S.session.messages.slice(start).map((message) => S.buildChatLine(message))
    );
  }
  /// options.scroll 为 false 时只画内容、不动滚动，供横滑时预渲染相邻页签。
  function renderChatTab(target = S.chatPane, tab = S.session.tab, options = {}) {
    // 记录滚动位置，重渲染后还原。
    const keepScroll = S.chatList.scrollTop;
    // 只有重画当前层才作废攒着的聊天行；横滑时预渲染邻页不影响正在显示的聊天。
    if (options.scroll !== false) {
      S.cancelChatFlush();
      // 换标签页或重画时先收起悬浮按钮，聊天页画完再按位置决定显隐。
      S.chatToBottom.classList.remove('is-shown');
    }
    // 从这里开始整表重画；聊天页签只重画窗口，SC / 关注 / 设置都是短列表。
    target.innerHTML = '';
    if (tab === 'chat') {
      if (target !== S.chatPane) {
        if (S.session.tab === 'chat') {
          // 当前就是聊天页：抄一份当前窗口，滑过去时内容与原来一致。
          target.replaceChildren(...[...S.chatPane.childNodes].map((node) => node.cloneNode(true)));
        } else {
          buildChatSnapshot(target);
        }
      } else if (!S.session.messages.length) {
        S.resetChatWindow();
        target.appendChild(S.placeholder(S.chatPlaceholderText(), 'danmaku'));
      } else {
        // 窗口自己负责定位与底部按钮，不必再走下面的滚动收尾。
        S.paintChatWindow({ bottom: true });
        return;
      }
    } else if (tab === 'sc') {
      // 一次只渲染一个 SC 列表。
      const nav = document.createElement('div');
      nav.className = 'superchat-view-nav';
      nav.appendChild(
        createSegGroup({
          small: true,
          label: 'SC 视图',
          active: S.session.scView,
          items: [
            { value: 'active', label: '正在显示', count: S.session.scMessages.length },
            { value: 'history', label: '历史', count: S.session.scHistory.length },
          ],
          onPick: (view) => {
            S.session.scView = view;
            renderChatTab();
          },
        })
      );
      target.appendChild(nav);

      if (S.session.scView === 'history') {
        if (!S.session.scHistory.length) {
          target.appendChild(S.placeholder('还没有归档的 SC', 'history'));
        } else {
          for (const message of S.session.scHistory) {
            const row = document.createElement('div');
            row.className = 'superchat-history-item';
            const ended = new Date(message.endedAt);
            const clock = `${String(ended.getHours()).padStart(2, '0')}:${String(ended.getMinutes()).padStart(2, '0')}`;
            row.innerHTML = `
            <span class="superchat-history-time" title="${message.reason === 'manual' ? '手动结束' : '到期自动结束'}">${clock}</span>
            <span class="superchat-history-main">
              <b>${escapeHtml(message.user || '用户')}</b>
              <em>${S.scPrice(message.sc)}</em>
              <span class="superchat-history-text">${escapeHtml(message.text)}</span>
            </span>`;
            target.appendChild(row);
          }
        }
      } else if (!S.session.scMessages.length) {
        target.appendChild(S.placeholder('当前没有正在显示的 SC', 'spark'));
      } else {
        for (const message of S.session.scMessages.slice().reverse()) {
          const card = document.createElement('div');
          card.className = 'superchat-card';
          card.dataset.end = String(message.sc.end_time ?? '');
          const { top, bottom } = S.scTierColors(message.sc);
          card.style.backgroundColor = top;
          card.innerHTML = `
          <div class="superchat-card-head">
            ${avatarHtml(message.user, message.sc.avatar, 32)}
            <b>${escapeHtml(message.user || '用户')}</b>
            <span class="superchat-price">${S.scPrice(message.sc)}</span>
            <button class="superchat-card-close" title="结束这条 SC">${icon('close', 13)}</button>
          </div>
          <div class="superchat-card-text">${escapeHtml(message.text)}</div>`;
          card.querySelector('.superchat-card-text').style.backgroundColor = bottom;
          card.querySelector('.superchat-card-close').addEventListener('click', () => S.removeScMessage(message, 'manual'));
          target.appendChild(card);
        }
        bindImageFallback(target);
      }
    } else if (tab === 'follow') {
      S.renderChatFollow(target);
    } else if (tab === 'settings') {
      S.renderChatSettings(target);
    }
    if (options.scroll === false) return;
    // 聊天停在最新一条，设置从头开始，SC 与关注保持原来的滚动位置。
    if (tab === 'chat') S.chatList.scrollTop = S.chatList.scrollHeight;
    else if (tab === 'settings') S.chatList.scrollTop = 0;
    else S.chatList.scrollTop = keepScroll;
    S.updateChatToBottom();
  }
  function chatGapToBottom() {
    return S.chatList.scrollHeight - S.chatList.scrollTop - S.chatList.clientHeight;
  }
  function updateChatToBottom() {
    // 只有「聊天」标签页有底部可言，SC / 关注 / 设置页不显示这个按钮。
    const show = S.session.tab === 'chat' && chatGapToBottom() > S.CHAT_BUTTON_GAP;
    S.chatToBottom.classList.toggle('is-shown', show);
  }
  function scrollChatToBottom() {
    S.chatStick = true;
    // 窗口没覆盖到末尾时直接重画到最新位置，滚过去只会停在未渲染的空区。
    if (S.windowEnd < S.session.messages.length) {
      S.paintChatWindow({ bottom: true });
      return;
    }
    S.chatList.scrollTop = S.chatList.scrollHeight;
    S.updateChatToBottom();
  }
  function chatDirection(tab) {
    const from = S.CHAT_TABS.indexOf(S.session.tab);
    const to = S.CHAT_TABS.indexOf(tab);
    if (from < 0 || to < 0 || from === to) return '';
    return to > from ? 'left' : 'right';
  }
  function neighbourChatTab(direction) {
    const index = S.CHAT_TABS.indexOf(S.session.tab);
    if (index < 0) return '';
    return S.CHAT_TABS[index + (direction === 'left' ? 1 : -1)] || '';
  }
  /// 聊天页上的浮层（竖屏 SC 浮层、弹幕连接提示）：离开聊天页滑出，进入聊天页滑入。
  /// 其余页签之间互切不动；进入聊天页时先挂 is-sliding，让只属于聊天页的浮层跟着出现。
  function chatOverlayStates(from, tab, sign, width) {
    if (from === tab || (from !== 'chat' && tab !== 'chat')) return [];
    const entering = from !== 'chat' && tab === 'chat';
    const base = entering ? sign * width : 0;
    const list = [];
    for (const node of [S.scChatLayer, S.$('chat-status')]) {
      if (!node) continue;
      if (entering) node.classList.add('is-sliding');
      list.push({ node, base });
    }
    return list;
  }
  function chatSlideApply(dx, ms) {
    const slide = S.chatSlide;
    const { peek, width, sign } = slide;
    const transition = ms ? `transform ${ms}ms var(--ease)` : 'none';
    S.chatPane.style.transition = transition;
    peek.style.transition = transition;
    S.chatPane.style.transform = `translate3d(${dx}px, 0, 0)`;
    // 预览层贴在当前层的外侧：左划从右边进来，右划从左边。
    peek.style.transform = `translate3d(${sign * width + dx}px, 0, 0)`;
    slide.progress = width ? Math.min(1, Math.abs(dx) / width) : 0;
    // 发送框、回到底部按钮与聊天页浮层跟着聊天内容同向滑入滑出。
    if (slide.composer) {
      S.composer.style.transition = transition;
      S.composer.style.transform = `translate3d(${slide.composerBase + dx}px, 0, 0)`;
    }
    for (const layer of slide.overlays) {
      layer.node.style.transition = transition;
      layer.node.style.transform = `translate3d(${layer.base + dx}px, 0, 0)`;
    }
    S.chatToBottom.style.transition = ms ? `translate ${ms}ms var(--ease)` : 'none';
    S.chatToBottom.style.translate = `${dx}px 0`;
  }
  function resetSlideComposer() {
    // 先按当前页签恢复显隐，再撤掉脱离布局与位移。
    S.updateComposer();
    S.composer.classList.remove('is-sliding');
    S.composer.style.transition = 'none';
    S.composer.style.transform = '';
    void S.composer.offsetWidth;
    S.composer.style.transition = '';
  }
  function chatSlideRelease() {
    const slide = S.chatSlide;
    if (!slide) return;
    slide.cancel?.();
    S.chat.classList.remove('is-chat-sliding');
    const { peek } = slide;
    // 先锁住过渡再复位，主层不要从上一格滑回来。
    S.chatPane.style.transition = 'none';
    S.chatPane.style.transform = '';
    peek.remove();
    void S.chatPane.offsetWidth;
    S.chatPane.style.transition = '';
    S.chatPane.style.willChange = '';
    if (slide.composer) {
      resetSlideComposer();
      // 滑入聊天页时发送框之前在布局外，恢复后列表变矮，重新贴底。
      if (S.session.tab === 'chat' && slide.composerBase !== 0) S.paintChatWindow({ bottom: true });
    }
    for (const layer of slide.overlays) {
      const node = layer.node;
      node.style.transition = 'none';
      node.style.transform = '';
      node.classList.remove('is-sliding');
      void node.offsetWidth;
      node.style.transition = '';
    }
    S.chatToBottom.style.transition = 'none';
    S.chatToBottom.style.translate = '';
    void S.chatToBottom.offsetWidth;
    S.chatToBottom.style.transition = '';
    S.chatSlide = null;
  }
  function chatSlideBegin(tab, direction) {
    if (S.chatSlide) return false;
    const width = S.chatList.clientWidth;
    if (!width) return false;
    const sign = direction === 'left' ? 1 : -1;
    const from = S.session.tab;
    const composer = S.composerVisible('chat') && (from === 'chat' || tab === 'chat');
    const peek = document.createElement('div');
    peek.className = 'chat-peek';
    // 目标是聊天页时发送框当前隐藏：先显示并脱离布局，当前页的列表高度不变。
    if (composer && from !== 'chat') {
      S.composer.classList.add('is-sliding');
      S.composer.classList.remove('hidden');
    }
    peek.style.height = `${S.chatList.clientHeight}px`;
    peek.style.top = `${S.chatList.scrollTop}px`;
    const inner = document.createElement('div');
    inner.className = 'chat-pane';
    peek.appendChild(inner);
    renderChatTab(inner, tab, { scroll: false });
    S.chatList.appendChild(peek);
    S.chatPane.style.willChange = 'transform';
    // 滑动期间裁剪聊天栏，发送框与回到底部按钮跟出边界时不压到画面上。
    S.chat.classList.add('is-chat-sliding');
    S.chatSlide = {
      peek, tab, width, sign, progress: 0, cancel: null, settling: false,
      composer,
      composerBase: from === 'chat' ? 0 : sign * width,
      overlays: chatOverlayStates(from, tab, sign, width),
    };
    chatSlideApply(0, 0);
    S.chatNav?.slide(0, chatTabElement(S.session.tab), chatTabElement(tab), 0);
    return true;
  }
  function chatSlideMove(dx) {
    if (!S.chatSlide || S.chatSlide.settling) return;
    const { width, tab } = S.chatSlide;
    // 到边界即停，拖过整屏不再跟手。
    const clamped = Math.max(-width, Math.min(width, dx));
    S.chatSlide.peek.style.top = `${S.chatList.scrollTop}px`;
    chatSlideApply(clamped, 0);
    // 下划线与顶栏一致，跟着手势走；夹在 0–1 之间。
    S.chatNav?.slide(Math.min(1, Math.abs(clamped) / width), chatTabElement(S.session.tab), chatTabElement(tab), 0);
  }
  function chatSlideSettle(commit, velocity = 0) {
    const slide = S.chatSlide;
    if (!slide || slide.settling) return;
    slide.settling = true;
    const { sign, width, tab } = slide;
    const ms = motionDelay(swipeSettleMs(commit, slide.progress, velocity));
    chatSlideApply(commit ? -sign * width : 0, ms);
    S.chatNav?.slide(commit ? 1 : 0, chatTabElement(S.session.tab), chatTabElement(tab), ms);
    S.chatNav?.stop();
    const cancel = settleTransform(slide.peek, ms, () => {
      slide.cancel = null;
      if (S.chatSlide !== slide) return;
      if (!commit) {
        chatSlideRelease();
        syncChatTabUnderline();
        return;
      }
      // 先把目标页签的内容画进主层，再撤预览层：否则主层先复位，
      // 会露出上一页一帧再换成新页。其余页签直接画进 chatPane，
      // 事件闭包里的 target 才不会指向预览层的临时容器。
      applyChatTab(tab);
      if (tab === 'chat') {
        S.paintChatWindow({ bottom: true });
      } else {
        renderChatTab(S.chatPane, tab, { scroll: false });
      }
      S.chatList.scrollTop = tab === 'chat' ? S.chatList.scrollHeight : 0;
      S.updateChatToBottom();
      chatSlideRelease();
    });
    if (S.chatSlide === slide) slide.cancel = cancel;
  }
  /// options.slide：点标签时走一次滑动；横滑手势自己开层。
  function applyChatTab(tab) {
    S.session.tab = tab;
    S.chat.dataset.tab = tab;
    for (const button of S.page.querySelectorAll('.chat-tabs .nav-tab')) {
      button.classList.toggle('active', button.dataset.tab === tab);
    }
    syncChatTabUnderline();
    S.updateComposer();
  }
  function setChatTab(tab, options = {}) {
    if (tab === S.session.tab) return;
    const direction = chatDirection(tab);
    if (options.slide && direction && currentMotion() !== 'off' && chatSlideBegin(tab, direction)) {
      // 先让起始位移落一帧，过渡才有起点。
      requestAnimationFrame(() => chatSlideSettle(true));
      return;
    }
    applyChatTab(tab);
    renderChatTab(S.chatPane, tab);
  }
  function syncChatTabUnderline() {
    S.chatNav?.refresh();
  }

  function chatTabElement(tab) {
    return S.page.querySelector(`.chat-tabs .nav-tab[data-tab="${tab}"]`);
  }

  Object.assign(S, { renderChatTab, chatGapToBottom, updateChatToBottom, scrollChatToBottom, chatDirection, neighbourChatTab, chatSlideApply, chatSlideRelease, chatSlideBegin, chatSlideMove, chatSlideSettle, applyChatTab, setChatTab, syncChatTabUnderline });
}
