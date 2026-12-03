// 直播间编排：先注册全部函数，再按原顺序初始化。
import { registerFrame, initFrame } from '../room/frame.js';
import { registerControls, initControls } from '../room/controls.js';
import { registerDanmaku, initDanmaku } from '../room/danmaku.js';
import { registerSc, initSc } from '../room/sc.js';
import { registerChatCore, initChatCore } from '../room/chat-core.js';
import { registerChatWindow, initChatWindow } from '../room/chat-window.js';
import { registerChatTabs, initChatTabs } from '../room/chat-tabs.js';
import { registerLayout, initLayout } from '../room/layout.js';
import { registerPlayback, initPlayback } from '../room/playback.js';
import { registerRoomInfo, initRoomInfo } from '../room/room-info.js';
import { registerMenus, initMenus } from '../room/menus.js';
import { registerDelay, initDelay } from '../room/delay.js';
import { registerDualPanel, initDualPanel } from '../room/dual-panel.js';
import { registerDanmakuSource, initDanmakuSource } from '../room/danmaku-source.js';
import { registerBoot, initBoot } from '../room/boot.js';

export function renderRoom(ctx, params = {}) {
  const S = { ctx, params };
  registerFrame(S);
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
  initSc(S);
  initChatCore(S);
  initChatWindow(S);
  initChatTabs(S);
  initLayout(S);
  initPlayback(S);
  initRoomInfo(S);
  initMenus(S);
  initDelay(S);
  initDualPanel(S);
  initDanmakuSource(S);
  initBoot(S);
  return S.result;
}
