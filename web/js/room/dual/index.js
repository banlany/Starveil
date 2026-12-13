// 同屏双路：状态机、开关与面板装配。
import { state } from '../../data/store/index.js';
import { showToast } from '../../ui/components/index.js';
import { registerDualPip } from './pip.js';
import { registerDualPanelView } from './panel.js';

export function registerDualPanel(S) {
  registerDualPip(S);
  registerDualPanelView(S);

  function closeDual() {
    if (!S.dual.state.open) {
      S.renderDualPanel();
      return;
    }
    S.dual.close();
    S.session.dualFlip = false;
    applyDualLayout();
    S.session.dualOffset = 0;
    S.session.dualDelayA = 0;
    S.session.dualDelayB = 0;
    // 弹幕连在 B 上时先交回 A，关闭同屏后聊天栏仍有数据。
    if (S.session.danmakuSource === 'b') S.switchDanmakuSource('a');
    // 关掉同屏能不能恢复画面，取决于「只播放音频」那个开关还在不在。
    S.syncAudioOnly();
    S.renderDualPanel();
  }
  function applyDualLayout() {
    const active = S.dual.state.open;
    const pipOn = active && S.session.dualPip.on;
    S.page.classList.toggle('is-dual', active);
    const close = S.$('pip-close');
    if (close) close.hidden = !pipOn;
    for (const el of [S.video, S.videoB]) el.classList.remove('is-main', 'is-pip', 'is-hidden');
    if (!active) {
      S.clearPipStyle();
      return;
    }
    S.applyScaleMode(state.settings.player.scaleMode);
    // flip=true 是 A 主 B 小；默认反过来。
    const mainEl = S.session.dualFlip ? S.video : S.videoB;
    const pipEl = S.session.dualFlip ? S.videoB : S.video;
    // 换主次时清掉小窗残留的 inline 尺寸与位置。
    S.clearPipStyle();
    mainEl.classList.add('is-main');
    if (pipOn) {
      pipEl.classList.add('is-pip');
      S.positionDualPip();
    } else {
      pipEl.classList.add('is-hidden');
    }
  }
  function setDualPip(on) {
    const next = Boolean(on);
    if (S.session.dualPip.on === next) return;
    S.session.dualPip.on = next;
    if (next) {
      // 重新打开小窗时回到「B 主 A 小」这个默认摆法。
      S.session.dualFlip = false;
      ensureAHasVideo();
    }
    applyDualLayout();
    S.renderDualPanel();
  }
  function ensureAHasVideo() {
    if (!S.session.audioOnlyUser) return;
    S.session.audioOnlyUser = false;
    S.syncAudioOnly();
    showToast('本房小窗需要画面，已关闭「只播放音频」', 'info', 2600);
  }
  function renderDualState() {
    if (S.dualPanelBody) S.renderDualPanel();
    const error = S.dual.state.error;
    if (error && error !== S.lastDualError) {
      S.lastDualError = error;
      showToast(error, 'error');
    }
    if (!error) S.lastDualError = '';
  }

  Object.assign(S, { closeDual, applyDualLayout, setDualPip, ensureAHasVideo, renderDualState });
}
