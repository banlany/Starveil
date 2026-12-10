// 弹幕层：创建、样式应用与发送。

import { createDanmakuLayer } from '../danmaku/index.js';
import { icon } from '../icons.js';
import { IS_MOBILE } from '../platform.js';
import { saveSettings, state } from '../store.js';

export function registerDanmaku(S) {
  function initDanmaku() {
    if (S.danmaku) return;
    // 初始设置直接交给渲染器，避免建好再重建一次。
    S.danmaku = createDanmakuLayer(S.layer, S.video, state.settings.danmaku);
    S.danmaku.setEnabled(S.session.danmakuEnabled);
  }
  function applyDanmakuStyle() {
    const config = state.settings.danmaku;
    // 安全边距由容器留白，库只在剩余区域内排轨道。
    let top = Math.max(0, Number(config.safeTop) || 0);
    let bottom = Math.max(0, Number(config.safeBottom) || 0);
    // 竖屏折叠聊天后舞台撑满一屏，顶栏与控制条压在画面上，弹幕让开这两条。
    if (IS_MOBILE && S.session.chatCollapsed && S.portraitQuery.matches) {
      top += S.$('room-topbar')?.offsetHeight || 0;
      bottom += S.$('player-controls')?.offsetHeight || 0;
    }
    S.layer.style.top = `${top}px`;
    S.layer.style.bottom = `${bottom}px`;
    applyBigEmojiSize(config.bigEmojiLines);
    // 聊天列表正文跟随弹幕字体；空值时清掉变量，落回界面字体。
    const family = String(config.fontFamily || '').trim();
    if (family) S.chatList?.style.setProperty('--dm-font', `"${family}"`);
    else S.chatList?.style.removeProperty('--dm-font');
    S.danmaku?.update(config);
  }
  function applyBigEmojiSize(lines) {
    const value = Math.max(1, Number(lines) || 2);
    document.documentElement.style.setProperty('--big-emoji-lines', String(value));
  }
  function setDanmakuEnabled(enabled) {
    S.session.danmakuEnabled = Boolean(enabled);
    state.settings.danmaku.enabled = S.session.danmakuEnabled;
    saveSettings();
    const footerButton = S.$('ctrl-danmaku');
    footerButton.innerHTML = icon(S.session.danmakuEnabled ? 'danmaku' : 'danmakuOff', 21);
    footerButton.title = S.session.danmakuEnabled ? '关闭弹幕（D）' : '开启弹幕（D）';
    // 重新开启需要调用 setEnabled(true) 恢复渲染循环。
    S.danmaku?.setEnabled(S.session.danmakuEnabled);
    syncEnabledSwitches();
    if (S.session.tab === 'chat' || S.session.tab === 'sc') S.renderChatTab();
  }
  function syncEnabledSwitches() {
    for (const button of document.querySelectorAll('.chat-settings #cs-enabled')) {
      button.setAttribute('aria-checked', String(S.session.danmakuEnabled));
    }
  }
  function blocked(message) {
    const config = state.settings.danmaku;
    if (!config.block) return false;
    const keywords = String(config.blockKeywords || '').split('\n').map((item) => item.trim()).filter(Boolean);
    return keywords.some((keyword) => message.text.includes(keyword));
  }
  /// 重复过滤用的键：content 只看内容；user 只看昵称（昵称在本机唯一）。
  /// 重复合并不走这里，固定按内容合并。
  function dedupeKeyOf(message) {
    if (state.settings.danmaku.dedupeMode === 'content') return message.text;
    // 没有昵称的消息退回内容，否则它们会全部并成同一条。
    return message.user ? `user:${message.user}` : message.text;
  }
  function deduped(message) {
    const config = state.settings.danmaku;
    if (!config.dedupe) return false;
    const now = Date.now();
    const windowMs = Math.max(1, Number(config.dedupeWindow) || 10) * 1000;
    const step = Math.max(2, Number(config.dedupeStep) || 2);
    const key = dedupeKeyOf(message);
    const entry = S.session.dedupe.get(key);
    const count = entry && now - entry.at < windowMs ? entry.count + 1 : 1;
    S.session.dedupe.set(key, { at: now, count });
    if (S.session.dedupe.size > 600) {
      // 按当前窗口清理：固定 15 秒会让长窗口的去重提前失效。
      for (const [item, value] of S.session.dedupe) {
        if (now - value.at > windowMs) S.session.dedupe.delete(item);
      }
      // 窗口内的条目按插入顺序淘汰，长窗口下也不让这张表无限增长。
      for (const item of S.session.dedupe.keys()) {
        if (S.session.dedupe.size <= 600) break;
        S.session.dedupe.delete(item);
      }
    }
    return count >= step;
  }
  function spawnDanmaku(message) {
    if (!S.session.danmakuEnabled || message.system || message.sc) return false;
    if (!S.danmaku) return false;
    // 关键词命中的弹幕不上屏，与重复合并无关。
    if (blocked(message)) return false;
    // 重复合并：同一条在窗口内只上一次屏，计数交给引擎；此时过滤步长不参与。
    if (state.settings.danmaku.merge) {
      S.danmaku.send({ ...message, mergeKey: message.text });
      return true;
    }
    if (deduped(message)) return false;
    S.danmaku.send(message);
    return true;
  }
  Object.assign(S, { initDanmaku, applyDanmakuStyle, applyBigEmojiSize, setDanmakuEnabled, syncEnabledSwitches, blocked, deduped, dedupeKeyOf, spawnDanmaku });
}

export function initDanmaku(S) {
  S.danmaku = null;

}
