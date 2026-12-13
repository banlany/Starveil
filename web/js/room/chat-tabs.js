// 聊天页签、设置面板与发送框：实现按职责拆在 room/chat/ 下，这里只做装配。
import { registerChatPlaceholder } from './chat/placeholder.js';
import { registerChatFollow } from './chat/follow.js';
import { registerChatPanel } from './chat/settings/index.js';
import { registerComposer } from './chat/composer.js';
import { registerChatView } from './chat/view.js';
import { createNavUnderline } from '../ui/controls/index.js';

export function registerChatTabs(S) {
  registerChatPlaceholder(S);
  registerChatFollow(S);
  registerChatPanel(S);
  registerComposer(S);
  registerChatView(S);
}

export function initChatTabs(S) {

  // ------------------------------------------------------------ 回到底部

  // 往上翻历史时新弹幕还在往下堆，底部会越来越远，给一个悬浮按钮直接跳回去。
  S.CHAT_PIN_GAP = 80; // 滚动后距底这么近就恢复跟随，新消息自动跟着滚
  S.CHAT_BUTTON_GAP = 160; // 拉开这么远才浮出按钮，免得轻微滚动就一直闪

  // ------------------------------------------------------------ 聊天栏翻页

  // 四个页签的固定顺序，决定横滑方向与相邻页。
  S.CHAT_TABS = ['chat', 'sc', 'follow', 'settings'];
  S.CHAT_SETTLE_MS = 220;
  S.chatSlide = null;

  // 标签下方的主色条：与顶栏共用一套测量，挂在聊天栏上。
  S.chatNav = createNavUnderline(S.page.querySelector('#chat-tabs'));

  // 发送框仅在「聊天」标签、且平台发送或本地弹幕开启时显示。

  // 发送纯文本弹幕，失败原因原样提示。

  // ------------------------------------------------------------ 竖屏画面尺寸

  /// 聊天区未折叠时预留 220px（矮屏按 35%）。
  S.MOBILE_CHAT_RESERVE = 220;
}
