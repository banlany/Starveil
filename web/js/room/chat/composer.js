// 聊天区底部的发送框：平台发送与本地弹幕共用一条输入。
import { api } from '../../data/api/index.js';
import { PLATFORM_META } from '../../ui/icons.js';
import { saveSettings, state } from '../../data/store/index.js';
import { confirmDialog, showToast } from '../../ui/components/index.js';

export function registerComposer(S) {
  function setLocalSend(value) {
    state.settings.danmaku.localSend = Boolean(value);
    saveSettings();
    updateComposer();
  }
  /// 输入框走哪条路：平台发送（实验功能，目前只有哔哩哔哩实现）优先，其次本地弹幕。
  /// 其他平台没有发送接口，开着平台发送也只走本地弹幕。
  function composerMode() {
    const config = state.settings.danmaku;
    if (config.sendEnabled && S.session.platform === 'bilibili') return 'platform';
    return config.localSend ? 'local' : 'off';
  }
  /// 发送框只在指定页签（默认当前）且发送功能开启时显示。
  function composerVisible(tab = S.session.tab) {
    return composerMode() !== 'off' && tab === 'chat';
  }
  function updateComposer() {
    const mode = composerMode();
    const visible = composerVisible();
    S.composer.classList.toggle('hidden', !visible);
    // 平台发送与本地弹幕共用一条输入框，靠提示条与占位文案区分，避免误发到平台。
    const platform = mode === 'platform';
    S.composerNote?.classList.toggle('hidden', !platform);
    S.chatInput.placeholder = platform
      ? '已连接到弹幕服务器，非本地弹幕…'
      : mode === 'local'
        ? '发个弹幕…（只在本机显示）'
        : '发个弹幕…';
  }
  async function submitDanmaku(event) {
    event?.preventDefault();
    const text = S.chatInput.value.trim();
    if (!text || S.session.sendingDanmaku) return;
    // 本地弹幕不走网络，直接进聊天区与弹幕层。
    if (composerMode() === 'local') {
      S.chatInput.value = '';
      S.pushLocalDanmaku(text);
      S.chatInput.focus();
      return;
    }
    const name = PLATFORM_META[S.session.platform]?.name || '平台';
    const ok = await confirmDialog({
      title: '发送到平台',
      text: `这条弹幕会真的发到${name}的弹幕服务器，直播间的其他人也能看到。`,
      okLabel: '发送',
    });
    if (!ok) {
      S.chatInput.focus();
      return;
    }
    S.session.sendingDanmaku = true;
    S.composer.classList.add('is-sending');
    try {
      await api.sendDanmaku(S.session.key, text);
      S.chatInput.value = '';
      showToast('弹幕已发送');
    } catch (error) {
      showToast(`发送失败：${error}`);
    } finally {
      S.session.sendingDanmaku = false;
      S.composer.classList.remove('is-sending');
      if (!S.session.destroyed) S.chatInput.focus();
    }
  }

  Object.assign(S, { setLocalSend, composerMode, composerVisible, updateComposer, submitDanmaku });
}
