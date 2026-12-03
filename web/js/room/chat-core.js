// chat-core：函数注册与初始化。
// 直播间：mpegts 播放、滚动弹幕、聊天面板、清晰度/线路、全屏。
import { api, canonicalImage, formatOnline, normalizePlatform, roomUrl } from '../api.js';
import { createDanmakuLayer } from '../danmaku/index.js';
import { DANMAKU_PRESETS, FPS_OPTIONS, PERF_OPTIONS } from '../danmaku/config.js';
import { signDouyinDanmaku } from '../douyin-sign-bridge.js';
import { expandDouyinEmoticons } from '../douyin-emoji.js';
import { plainEmoticonText } from '../danmaku/emoticon-text.js';
import { createDualPlayback, seekInBuffer } from '../dual-player.js';
import { BUFFER_PRESETS, flvBufferOptions, hlsBufferOptions } from '../player-buffer.js';
import { icon, PLATFORM_META, platformIcon } from '../icons.js';
import { IS_MOBILE } from '../platform.js';
import { openFontPicker, fontLabelOf } from '../font-picker.js';
import { bindHorizontalSwipe } from '../swipe.js';
import {
  addWatchTime,
  DEFAULT_SETTINGS,
  isFollowing,
  loadFollow,
  loadLogin,
  recordHistory,
  saveSettings,
  state,
  toggleFollow,
  touchFollowVisit,
  updateFollow,
} from '../store.js';
import {
  avatarHtml,
  bindImageFallback,
  confirmDialog,
  escapeHtml,
  openMenu,
  openModal,
  promptDialog,
  toast,
} from '../ui.js';
import { currentMotion, motionDelay } from '../motion.js';

import * as cfg from './config.js';
import { presetChoices, fixedChoices, platformBadge } from './format.js';
const { MAX_MESSAGES, QUALITY_KEY, REFRESH_INFO_INTERVAL, SC_BACKFILL_MIN_MS, SC_FLOAT_MIN_MS, SC_PRICE_FULL, SC_FLOAT_MAX_CHOICES, SC_FLOAT_MAX_DEFAULT, CS_PRESETS, SCALE_MODES } = cfg;

export function registerChatCore(S) {
  function pushMessage(message, platform = S.session.platform) {
    // 房间实时数据包没有正文，只更新头部与信息面板。
    if (message.stats) {
      S.applyRoomStats(message.stats, platform);
      if (!message.text) return;
    }
    const text = message.text == null ? '' : String(message.text);
    const entry = {
      user: message.user || '',
      // 不要写成 `message.text || ''`：数字 0 之类的假值会被吞掉。
      text,
      color: message.color,
      system: Boolean(message.system),
      position: Number(message.position) || 0,
      sc: message.sc || null,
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
    // 补进来的历史 SC 只进 SC 页签，不进聊天流。
    if (!entry.historical) {
      S.session.messages.push(entry);
      // 到达上限时整段丢掉最早的一批：逐条 shift 会连行高表一起错位。
      if (S.session.messages.length > MAX_MESSAGES) S.trimMessages();
    }
    if (entry.sc) {
      S.session.scMessages.push(entry);
      if (S.session.scMessages.length > 100) S.session.scMessages.shift();
      const counter = S.$('sc-count');
      if (counter) counter.textContent = String(S.session.scMessages.length);
      S.scheduleScRemoval(entry);
      S.scheduleScFloatHide(entry);
      S.renderScOverlay();
      if (S.session.tab === 'sc') {
        S.renderChatTab();
        // 计数位数变了（9 → 10）标签会变宽，色条得跟着重新对齐。
        S.syncChatTabUnderline();
      }
      if (entry.historical) return;
    }
    if (!entry.system && !entry.sc) S.spawnDanmaku(entry);
    if (S.session.tab === 'chat') S.queueChatLine(entry);
  }
  function backfillSuperChats(list) {
    if (!Array.isArray(list) || !list.length) return;
    const now = Date.now();
    const pending = list
      .filter((item) => Number(item?.sc?.end_time) * 1000 - now >= SC_BACKFILL_MIN_MS)
      .sort((a, b) => (Number(a?.sc?.start_time) || 0) - (Number(b?.sc?.start_time) || 0));
    for (const item of pending) pushMessage({ ...item, historical: true });
  }
  function escapeRegExp(text) {
    return text.replace(/[.*+?^S.${}()|[\]\\]/g, '\\$&');
  }
  function chatEmojiImage(key, url, big = false) {
    const image = document.createElement('img');
    // 大表情按设置的行数绘制，高度由 CSS 变量 --big-emoji-lines 决定；小表情跟行高。
    image.className = big ? 'chat-emoji is-big' : 'chat-emoji';
    image.src = url;
    image.alt = key;
    image.loading = 'lazy';
    // 图片挂了就退回文字，不要把整条弹幕变空白。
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
    // 同一个 key 可能对应不同的图（每个房间都有自己那套 `[热]`），按出现顺序取第一个。
    const entryByKey = new Map();
    for (const emoticon of list || []) {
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
    const pattern = new RegExp(keys.map(escapeRegExp).join('|'), 'g');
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
    line.className = `chat-line${message.system ? ' system' : ''}${message.sc ? ' sc' : ''}`;
    if (!message.system) {
      if (message.sc) {
        const tag = document.createElement('span');
        tag.className = 'sc-tag';
        tag.textContent = `SC ¥${message.sc.price}`;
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
  Object.assign(S, { pushMessage, backfillSuperChats, escapeRegExp, chatEmojiImage, fillChatText, buildChatLine });
}

export function initChatCore(S) {

  /// 进房补齐尚未到期的 SC（B 站 getInfoByRoom），只进 SC 页签列表。

  // 正则里的特殊字符要转义：表情 key 自带 `[` `]`，不转义会被当成字符组。


  /// 聊天行正文：把表情占位符换成图标，按聊天区字号缩放。

  /// 造一条聊天行，只建 DOM 不插入聊天列表。

  /// 每帧最多上屏多少行（见 flushChatLines）。
}
