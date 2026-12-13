// 聊天区的占位说明与骨架：没消息时显示连接状态。
import { icon } from '../../ui/icons.js';
import { state } from '../../data/store/index.js';
import { escapeHtml } from '../../ui/components/index.js';
import { skeletonChat } from '../../ui/skeleton.js';

export function registerChatPlaceholder(S) {
  /// 聊天区骨架：刚进房还没到弹幕时占位，第一条消息到达由 flushChatLines 换掉。
  function showChatSkeleton() {
    if (S.session.tab !== 'chat' || S.session.messages.length) return;
    const pane = S.chatPane;
    if (pane.querySelector('.chat-skeleton')) return;
    pane.querySelector('.chat-placeholder')?.remove();
    pane.appendChild(skeletonChat(8));
    // 冷清的房间不能一直挂着骨架：到点换回占位说明。
    setTimeout(() => {
      const box = pane.querySelector('.chat-skeleton');
      if (!box || S.session.messages.length) return;
      box.replaceWith(placeholder(chatPlaceholderText(), 'danmaku'));
    }, 6000);
  }

  function placeholder(text, iconName = 'danmaku') {
    const box = document.createElement('div');
    box.className = 'chat-placeholder';
    box.innerHTML = `${icon(iconName, 26)}<div>${escapeHtml(text)}</div>`;
    return box;
  }
  function chatPlaceholderText() {
    const state_ = S.session.danmakuStatus?.state;
    if (state_ === 'unsupported') return '本平台暂不支持弹幕';
    if (state_ === 'failed') return '弹幕未连接，原因见上方提示';
    if (state_ === 'connected') return '已连接弹幕服务器，还没有人发弹幕';
    return '正在连接弹幕服务器…';
  }
  function refreshChatPlaceholder() {
    if (S.session.tab !== 'chat' || S.session.messages.length) return;
    const label = S.chatPane.querySelector('.chat-placeholder > div');
    if (!label) return;
    const text = chatPlaceholderText();
    if (label.textContent !== text) label.textContent = text;
  }

  Object.assign(S, { placeholder, chatPlaceholderText, refreshChatPlaceholder, showChatSkeleton });
}
