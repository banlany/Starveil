// 直播间编排：注册全部函数后按顺序初始化。
import { initFrame } from '../room/frame.js';
import { registerControls, initControls } from '../room/controls.js';
import { registerDanmaku, initDanmaku } from '../room/danmaku.js';
import { registerSc } from '../room/sc.js';
import { registerChatCore } from '../room/chat-core.js';
import { registerChatWindow, initChatWindow } from '../room/chat-window.js';
import { registerChatTabs, initChatTabs } from '../room/chat-tabs.js';
import { registerLayout, initLayout } from '../room/layout.js';
import { registerPlayback, initPlayback } from '../room/playback.js';
import { registerRoomInfo } from '../room/room-info.js';
import { registerMenus } from '../room/menus.js';
import { registerDelay, initDelay } from '../room/delay.js';
import { registerDualPanel } from '../room/dual-panel.js';
import { registerDanmakuSource, initDanmakuSource } from '../room/danmaku-source.js';
import { registerBoot, initBoot } from '../room/boot.js';

export function renderRoom(ctx, params = {}) {
  const S = { ctx, params };
  registerControls(S);
  registerDanmaku(S);
  registerSc(S);
  registerChatCore(S);
  registerChatWindow(S);
  registerChatTabs(S);
  registerLayout(S);
  registerPlayback(S);
  registerRoomInfo(S);
  registerMenus(S);
  registerDelay(S);
  registerDualPanel(S);
  registerDanmakuSource(S);
  registerBoot(S);

  initFrame(S);
  initControls(S);
  initDanmaku(S);
  initChatWindow(S);
  initChatTabs(S);
  initLayout(S);
  initPlayback(S);
  initDelay(S);
  initDanmakuSource(S);
  initBoot(S);
  return S.result;
}
