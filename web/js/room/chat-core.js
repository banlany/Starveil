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
  function guardAsSc() {
    return state.settings.player.superChatGuardAsSc === true;
  }
  function giftAsSc() {
    return state.settings.player.superChatGiftAsSc !== false;
  }
  let guardScSeq = 0;
  /// 舰长 / 钻粉没有平台 SC 数据，按播报补贴一份：角色名当徽标，60 秒后随 SC 计时归档。
  function guardScOf(entry) {
    const start = Math.floor((entry.at || Date.now()) / 1000);
    return {
      id: `guard-${start}-${++guardScSeq}`,
      price: 0,
      label: entry.guard?.role || '舰长',
      avatar: '',
      background_color: '',
      background_bottom_color: '',
      start_time: start,
      end_time: start + 60,
      kind: 'guard',
    };
  }
  /// 关闭聊天区播报时，把已插入的 SC、舰长 / 钻粉行及停用的礼物行从聊天记录里移除并重排窗口。
  function pruneChatBroadcastLines() {
    if (showChatBroadcasts()) return;
    const kept = S.session.messages.filter((entry) => !entry.sc && !entry.guard && !entry.gift);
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
      gift: null,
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
    // 大礼物按开关决定是否视为 SC：关闭时退成普通聊天消息，不进 SC 页签与浮层。
    if (entry.sc?.kind === 'gift' && !giftAsSc()) {
      entry.gift = entry.sc;
      entry.sc = null;
    }
    // 舰长 / 钻粉按开关并入 SC 页签与浮层；聊天行仍按舰长胶囊渲染。
    if (entry.guard && guardAsSc() && !entry.sc) entry.sc = guardScOf(entry);
    const inChat = !(entry.sc || entry.guard || entry.gift) || showChatBroadcasts();
    // 补进来的历史 SC 只进 SC 页签，不进聊天流；关闭聊天区播报时 SC 与舰长 / 钻粉也不进聊天记录。
    if (!entry.historical && inChat) {
      S.session.messages.push(entry);
      // 到达上限时整段丢掉最早的一批：逐条 shift 会连行高表一起错位。
      if (S.session.messages.length > messageLimit()) S.trimMessages();
    }
    if (entry.sc) {
      S.registerScEntry(entry);
      if (entry.historical) return;
    }
    if (!entry.system && !entry.sc && !entry.guard && !entry.gift) S.spawnDanmaku(entry);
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
  /// 切换「视为 SC」开关后，把本场已有的舰长 / 钻粉与礼物在聊天与 SC 之间同步。
  function syncScSourceFilters() {
    const guardOn = guardAsSc();
    const giftOn = giftAsSc();
    const now = Date.now();
    let changed = false;
    for (const entry of S.session.messages) {
      if (entry.guard) {
        if (guardOn && !entry.sc && now - (entry.at || 0) < 60_000) {
          entry.sc = guardScOf(entry);
          S.registerScEntry(entry);
          changed = true;
        } else if (!guardOn && entry.sc?.kind === 'guard') {
          S.dropScEntry(entry);
          entry.sc = null;
          changed = true;
        }
      }
      if (entry.gift || entry.sc?.kind === 'gift') {
        if (!giftOn && entry.sc) {
          S.dropScEntry(entry);
          entry.gift = entry.sc;
          entry.sc = null;
          changed = true;
        } else if (giftOn && entry.gift && !entry.sc) {
          const end = Number(entry.gift.end_time) * 1000;
          if (end > now) {
            entry.sc = entry.gift;
            delete entry.gift;
            S.registerScEntry(entry);
            changed = true;
          }
        }
      }
    }
    if (changed && S.session.tab === 'chat') {
      S.resetChatWindow();
      S.renderChatTab();
    } else if (changed && S.session.tab === 'sc') {
      S.renderChatTab();
    }
    S.renderScOverlay();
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
    const scLine = Boolean(message.sc) && !message.guard;
    line.className = `chat-line${message.system ? ' system' : ''}${scLine ? ' sc' : ''}${message.guard ? ' guard' : ''}`;
    if (!message.system) {
      if (message.guard) {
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
      } else if (message.sc) {
        const tag = document.createElement('span');
        tag.className = 'superchat-tag';
        tag.textContent = `SC ${S.scPrice(message.sc)}`;
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = `${message.user}：`;
        const text = document.createElement('span');
        text.className = 'text';
        fillChatText(text, message);
        line.append(tag, who, text);
        S.paintScChatLine(line, message.sc);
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
  Object.assign(S, { pushMessage, pushLocalDanmaku, accentColor, backfillSuperChats, syncScSourceFilters, escapeRegExp, chatEmojiImage, fillChatText, buildChatLine, pruneChatBroadcastLines });
}
