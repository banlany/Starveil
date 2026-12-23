// 消息入队与聊天行构造。

import { expandDouyinEmoticons } from '../data/douyin-emoji.js';
import { plainEmoticonText } from '../danmaku/emoticon-text.js';
import { icon } from '../ui/icons.js';
import { state } from '../data/store/index.js';
import * as cfg from './config.js';
const { messageLimit, SC_BACKFILL_MIN_MS } = cfg;

/// 表情 key 自带 `[` `]`，拼进正则前先转义。
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/// 同一套表情 key 的匹配正则复用，不逐条消息新建。
const emojiPatterns = new Map();
function emojiPattern(keys) {
  const signature = JSON.stringify(keys);
  let pattern = emojiPatterns.get(signature);
  if (!pattern) {
    if (emojiPatterns.size >= 64) emojiPatterns.clear();
    pattern = new RegExp(keys.map(escapeRegExp).join('|'), 'g');
    emojiPatterns.set(signature, pattern);
  }
  return pattern;
}

export function registerChatCore(S) {
  function showChatBroadcasts() {
    return state.settings.chat?.showScInChat !== false;
  }
  /// 关闭聊天区播报时，把已插入的 SC、舰长 / 钻粉行从聊天记录里移除并重排窗口。
  function pruneChatBroadcastLines() {
    if (showChatBroadcasts()) return;
    const kept = S.session.messages.filter((entry) => !entry.sc && !entry.guard);
    if (kept.length === S.session.messages.length) return;
    S.session.messages = kept;
    S.resetChatWindow();
    if (S.session.tab === 'chat') S.renderChatTab();
  }
  function pushMessage(message, platform = S.session.platform) {
    // 房间实时数据包没有正文，只更新头部与信息面板。
    if (message.stats) {
      S.applyRoomStats(message.stats, platform);
      if (!message.text) return;
    }
    const text = message.text == null ? '' : String(message.text);
    const entry = {
      user: message.user || '',
      // 用 == null 判断而非 ||：数字 0 是有效正文。
      text,
      color: message.color,
      system: Boolean(message.system),
      position: Number(message.position) || 0,
      sc: message.sc || null,
      guard: message.guard || null,
      // 表情信息需带到弹幕层与聊天栏；抖音小表情按本地表情表补齐。
      // 按弹幕来源平台判断：B 路接抖音时主平台仍是 B 站。
      emoticons:
        platform === 'douyin'
          ? expandDouyinEmoticons(text, message.emoticons) || undefined
          : Array.isArray(message.emoticons) && message.emoticons.length
            ? message.emoticons
            : undefined,
      at: Date.now(),
      // 进房补的悬挂 SC：只进 SC 标签页列表，不进左下角悬浮堆叠。
      historical: Boolean(message.historical),
    };
    // 同一条 SC 可能既在进房快照里、又被 WS 推一次（两边是同一套 id）。
    if (entry.sc?.id && S.session.scMessages.some((item) => item.sc?.id === entry.sc.id)) return;
    const inChat = !(entry.sc || entry.guard) || showChatBroadcasts();
    // 补进来的历史 SC 只进 SC 页签，不进聊天流；关闭聊天区播报时 SC 与舰长 / 钻粉也不进聊天记录。
    if (!entry.historical && inChat) {
      S.session.messages.push(entry);
      // 到达上限时整段丢掉最早的一批：逐条 shift 会连行高表一起错位。
      if (S.session.messages.length > messageLimit()) S.trimMessages();
    }
    if (entry.sc) {
      S.session.scMessages.push(entry);
      if (S.session.scMessages.length > 100) S.session.scMessages.shift();
      const counter = S.$('superchat-count');
      if (counter) counter.textContent = String(S.session.scMessages.length);
      S.scheduleScRemoval(entry);
      S.addScFloat(entry);
      S.scheduleScFloatHide(entry);
      S.renderScOverlay();
      if (S.session.tab === 'sc') {
        S.renderChatTab();
        // 计数位数变了（9 → 10）标签会变宽，色条得跟着重新对齐。
        S.syncChatTabUnderline();
      }
      if (entry.historical) return;
    }
    if (!entry.system && !entry.sc && !entry.guard) S.spawnDanmaku(entry);
    if (inChat && S.session.tab === 'chat') S.queueChatLine(entry);
  }
  /// 本地弹幕的主题色：从界面变量取，弹幕层在 Worker 里跑，取不到 DOM 计算值，
  /// 所以发送时在主线程取好随消息一起带下去。
  function accentColor() {
    try {
      const value = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      if (value) return value;
    } catch {
      /* 取不到就用默认皮肤的雾蓝 */
    }
    return '#5b8def';
  }
  /// 本地弹幕：只进本机的弹幕层与聊天区，不发往平台。
  function pushLocalDanmaku(text) {
    const entry = { user: '我', text: String(text ?? ''), system: false, local: true, at: Date.now() };
    if (!entry.text) return;
    S.session.messages.push(entry);
    if (S.session.messages.length > messageLimit()) S.trimMessages();
    S.danmaku?.send({ ...entry, box: accentColor() });
    if (S.session.tab === 'chat') S.queueChatLine(entry);
  }
  /// 进房补齐尚未到期的 SC（B 站 getInfoByRoom），只进 SC 页签列表。
  function backfillSuperChats(list) {
    if (!Array.isArray(list) || !list.length) return;
    const now = Date.now();
    const pending = list
      .filter((item) => Number(item?.sc?.end_time) * 1000 - now >= SC_BACKFILL_MIN_MS)
      .sort((a, b) => (Number(a?.sc?.start_time) || 0) - (Number(b?.sc?.start_time) || 0));
    for (const item of pending) pushMessage({ ...item, historical: true });
  }
  function chatEmojiImage(key, url, big = false) {
    const image = document.createElement('img');
    // 大表情按设置的行数绘制，高度由 CSS 变量 --big-emoji-lines 决定；小表情跟行高。
    image.className = big ? 'chat-emoji is-big' : 'chat-emoji';
    image.src = url;
    image.alt = key;
    image.loading = 'lazy';
    // 图片加载失败时换成文字。
    image.addEventListener('error', () => image.replaceWith(document.createTextNode(key)));
    return image;
  }
  function fillChatText(node, message) {
    const text = message.text == null ? '' : String(message.text);
    const list = Array.isArray(message.emoticons) ? message.emoticons : null;
    if (state.settings.danmaku.emoji === false) {
      node.textContent = plainEmoticonText(message);
      return;
    }
    if (!list || !list.length) {
      node.textContent = text;
      return;
    }
    // 同一个 key 可能对应不同的图（每个房间都有自己那套 `[热]`），按出现顺序取第一个。
    const entryByKey = new Map();
    for (const emoticon of list) {
      const key = typeof emoticon?.key === 'string' ? emoticon.key : '';
      const url = typeof emoticon?.url === 'string' ? emoticon.url : '';
      if (key && url && !entryByKey.has(key)) entryByKey.set(key, { url, big: Boolean(emoticon.big) });
    }
    if (!entryByKey.size) {
      node.textContent = text;
      return;
    }
    // 一次扫描再切片，重复表情全部替换，长 key 优先匹配。
    const keys = [...entryByKey.keys()].sort((a, b) => b.length - a.length);
    const pattern = emojiPattern(keys);
    let cursor = 0;
    for (const match of text.matchAll(pattern)) {
      const at = match.index ?? 0;
      if (at > cursor) node.appendChild(document.createTextNode(text.slice(cursor, at)));
      const entry = entryByKey.get(match[0]);
      node.appendChild(chatEmojiImage(match[0], entry.url, entry.big));
      cursor = at + match[0].length;
    }
    if (cursor < text.length) node.appendChild(document.createTextNode(text.slice(cursor)));
  }
  function buildChatLine(message) {
    const line = document.createElement('div');
    line.className = `chat-line${message.system ? ' system' : ''}${message.sc ? ' sc' : ''}${message.guard ? ' guard' : ''}`;
    if (!message.system) {
      if (message.sc) {
        const tag = document.createElement('span');
        tag.className = 'superchat-tag';
        tag.textContent = `SC ¥${Number(message.sc.price) || 0}`;
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = `${message.user}：`;
        const text = document.createElement('span');
        text.className = 'text';
        fillChatText(text, message);
        line.append(tag, who, text);
        S.paintScChatLine(line, message.sc);
      } else if (message.guard) {
        const fan = message.guard.role === '钻粉';
        const tag = document.createElement('span');
        tag.className = 'guard-tag';
        tag.innerHTML = icon(fan ? 'diamond' : 'anchor', 12);
        const label = document.createElement('span');
        label.textContent = `${message.guard.role} · ${message.guard.duration}`;
        tag.append(label);
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = `${message.user}：`;
        const text = document.createElement('span');
        text.className = 'text';
        fillChatText(text, message);
        line.append(tag, who, text);
      } else {
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = `${message.user}：`;
        // 本地弹幕的「我」用主题色，正文保持聊天区默认色。
        if (message.local) who.classList.add('is-self');
        const text = document.createElement('span');
        text.className = 'text';
        fillChatText(text, message);
        if (message.color && message.color !== 0xffffff) {
          text.style.color = `#${Number(message.color).toString(16).padStart(6, '0')}`;
        } else {
          // 白色弹幕在浅色聊天区改用正文色，其余保留平台下发颜色。
          text.classList.add('text-plain');
        }
        line.append(who, text);
      }
    } else {
      line.textContent = message.text;
    }
    return line;
  }
  Object.assign(S, { pushMessage, pushLocalDanmaku, accentColor, backfillSuperChats, escapeRegExp, chatEmojiImage, fillChatText, buildChatLine, pruneChatBroadcastLines });
}
