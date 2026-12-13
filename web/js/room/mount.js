// 直播间编排：注册全部函数后按顺序初始化。
import { initFrame } from './frame.js';
import { registerControls, initControls } from './controls.js';
import { registerDanmaku, initDanmaku } from './danmaku.js';
import { registerSc } from './sc.js';
import { registerChatCore } from './chat-core.js';
import { registerChatWindow, initChatWindow } from './chat-window.js';
import { registerChatTabs, initChatTabs } from './chat-tabs.js';
import { registerLayout, initLayout } from './layout.js';
import { registerPlayback, initPlayback } from './playback/index.js';
import { registerRoomInfo } from './room-info.js';
import { registerMenus } from './menus.js';
import { registerStatsPanels } from './stats-panel.js';
import { registerDelay, initDelay } from './delay.js';
import { registerDualPanel } from './dual-screen.js';
import { registerDanmakuSource, initDanmakuSource } from './danmaku-source.js';
import { registerBoot, initBoot } from './boot.js';
import { registerVolume } from './volume.js';

export function renderRoom(ctx, params = {}) {
  const S = { ctx, params };
  registerVolume(S);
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
  registerStatsPanels(S);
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
