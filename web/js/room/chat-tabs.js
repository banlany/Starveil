// chat-tabs：函数注册与初始化。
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

export function registerChatTabs(S) {
  function placeholder(text, iconName = 'danmaku') {
    const box = document.createElement('div');
    box.className = 'chat-placeholder';
    box.innerHTML = `${icon(iconName, 26)}<div>${escapeHtml(text)}</div>`;
    return box;
  }
  function chatPlaceholderText() {
    const state_ = S.session.danmakuStatus?.state;
    if (state_ === 'unsupported') return '本平台暂不支持弹幕';
    if (state_ === 'failed') return '弹幕未连接，原因见上方提示';
    if (state_ === 'connected') return '已连接弹幕服务器，还没有人发弹幕';
    return '正在连接弹幕服务器…';
  }
  function refreshChatPlaceholder() {
    if (S.session.tab !== 'chat' || S.session.messages.length) return;
    const label = S.chatPane.querySelector('.chat-placeholder > div');
    if (!label) return;
    const text = chatPlaceholderText();
    if (label.textContent !== text) label.textContent = text;
  }
  async function refreshRoomFollowStatus() {
    if (S.session.followRefreshing) return;
    const list = loadFollow();
    if (!list.length) return;
    S.session.followRefreshing = true;
    const button = S.chatPane.querySelector('#chat-follow-refresh');
    button?.classList.add('is-loading');
    let cursor = 0;
    const worker = async () => {
      while (cursor < list.length) {
        const item = list[cursor++];
        try {
          const payload = await api.openRoom(item.platform, item.room_id);
          updateFollow(item.platform, item.room_id, {
            live: Boolean(payload.detail.live),
            title: payload.detail.title || item.title,
            user_name: payload.detail.user_name || item.user_name,
            avatar: payload.detail.avatar || item.avatar || '',
            cover: payload.detail.cover || item.cover || '',
            online: Number(payload.detail.online) || 0,
          });
        } catch {
          /* 忽略单个失败 */
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker));
    S.session.followRefreshing = false;
    if (S.session.tab === 'follow') renderChatTab();
    toast('关注直播状态已刷新', 'success');
  }
  function renderChatTab(target = S.chatPane, tab = S.session.tab, options = {}) {
    // 记录滚动位置，重渲染后还原。
    const keepScroll = S.chatList.scrollTop;
    // 只有重画当前层才作废攒着的聊天行；横滑时预渲染邻页不影响正在显示的聊天。
    if (options.scroll !== false) {
      S.cancelChatFlush();
      // 换标签页或重画时先收起悬浮按钮，聊天分支画完再按实际位置决定要不要露出。
      S.chatToBottom.classList.remove('is-shown');
    }
    // 从这里开始整表重画；聊天页签只重画窗口，SC / 关注 / 设置都是短列表。
    target.innerHTML = '';
    if (tab === 'chat') {
      if (target !== S.chatPane) {
        // 横滑预览层：抄一份当前窗口，滑过去时内容与原来一致。
        target.replaceChildren(...[...S.chatPane.childNodes].map((node) => node.cloneNode(true)));
      } else if (!S.session.messages.length) {
        S.resetChatWindow();
        target.appendChild(placeholder(chatPlaceholderText(), 'danmaku'));
      } else {
        // 窗口自己负责定位与底部按钮，不必再走下面的滚动收尾。
        S.paintChatWindow({ bottom: true });
        return;
      }
    } else if (tab === 'sc') {
      // 一次只渲染一个 SC 列表。
      const nav = document.createElement('div');
      nav.className = 'sc-view-nav';
      nav.innerHTML = `
        <button data-view="active" class="${S.session.scView === 'active' ? 'active' : ''}">正在显示 ${S.session.scMessages.length}</button>
        <button data-view="history" class="${S.session.scView === 'history' ? 'active' : ''}">历史 ${S.session.scHistory.length}</button>`;
      nav.querySelectorAll('button').forEach((button) => {
        button.addEventListener('click', () => {
          S.session.scView = button.dataset.view;
          renderChatTab();
        });
      });
      target.appendChild(nav);

      if (S.session.scView === 'history') {
        if (!S.session.scHistory.length) {
          target.appendChild(placeholder('还没有归档的 SC', 'history'));
        } else {
          for (const message of S.session.scHistory) {
            const row = document.createElement('div');
            row.className = 'sc-history-item';
            const ended = new Date(message.endedAt);
            const clock = `${String(ended.getHours()).padStart(2, '0')}:${String(ended.getMinutes()).padStart(2, '0')}`;
            row.innerHTML = `
            <span class="sc-history-time" title="${message.reason === 'manual' ? '手动结束' : '到期自动结束'}">${clock}</span>
            <span class="sc-history-main">
              <b>${escapeHtml(message.user || 'B 站用户')}</b>
              <em>¥${Number(message.sc?.price) || 0}</em>
              <span class="sc-history-text">${escapeHtml(message.text)}</span>
            </span>`;
            target.appendChild(row);
          }
        }
      } else if (!S.session.scMessages.length) {
        target.appendChild(placeholder('当前没有正在显示的 SC', 'spark'));
      } else {
        for (const message of S.session.scMessages.slice().reverse()) {
          const card = document.createElement('div');
          card.className = 'sc-card';
          card.dataset.end = String(message.sc.end_time ?? '');
          const { top, bottom } = S.scTierColors(message.sc);
          card.style.backgroundColor = top;
          card.innerHTML = `
          <div class="sc-card-head">
            ${avatarHtml(message.user, message.sc.avatar, 32)}
            <b>${escapeHtml(message.user || 'B 站用户')}</b>
            <span class="sc-price">¥${Number(message.sc.price) || 0}</span>
            <button class="sc-card-close" title="结束这条 SC">${icon('close', 13)}</button>
          </div>
          <div class="sc-card-text">${escapeHtml(message.text)}</div>`;
          card.querySelector('.sc-card-text').style.backgroundColor = bottom;
          card.querySelector('.sc-card-close').addEventListener('click', () => S.removeScMessage(message, 'manual'));
          target.appendChild(card);
        }
        bindImageFallback(target);
      }
    } else if (tab === 'follow') {
      // 只列正在直播的关注，副标题只保留平台名，直播状态用左侧圆点表达。
      const all = loadFollow();
      const follows = all.filter((item) => item.live).slice(0, 40);
      const toolbar = document.createElement('div');
      toolbar.className = 'chat-follow-toolbar';
      toolbar.innerHTML = `<span>${follows.length} 位正在直播</span><button class="btn small" id="chat-follow-refresh">${icon('refresh', 13)} 刷新状态</button>`;
      toolbar.querySelector('#chat-follow-refresh').addEventListener('click', refreshRoomFollowStatus);
      target.appendChild(toolbar);
      if (!follows.length) {
        target.appendChild(placeholder(all.length ? '关注的主播都还没开播' : '你还没有关注其他主播', 'follow'));
      } else {
        const grid = document.createElement('div');
        grid.className = 'chat-follow-grid';
        for (const item of follows) {
          const card = document.createElement('button');
          card.type = 'button';
          card.className = 'chat-follow-card';
          card.innerHTML = `
          ${avatarHtml(item.user_name, item.avatar || item.cover, 38)}
          <span class="chat-follow-info">
            <b title="${escapeHtml(item.user_name || '未知主播')}">${escapeHtml(item.user_name || '未知主播')}</b>
            <small><i class="chat-follow-dot live"></i>${escapeHtml(PLATFORM_META[item.platform]?.short || item.platform)}</small>
          </span>`;
          card.addEventListener('click', () => S.ctx.openRoom(item.platform, item.room_id));
          grid.appendChild(card);
        }
        target.appendChild(grid);
        bindImageFallback(grid);
      }
    } else if (tab === 'settings') {
      renderChatSettings(target);
    }
    if (options.scroll === false) return;
    // 聊天停在最新一条，设置从头开始，SC 与关注保持原来的滚动位置。
    if (tab === 'chat') S.chatList.scrollTop = S.chatList.scrollHeight;
    else if (tab === 'settings') S.chatList.scrollTop = 0;
    else S.chatList.scrollTop = keepScroll;
    updateChatToBottom();
  }
  function renderChatSettings(target = S.chatPane) {
    const config = state.settings.danmaku;
    const wrap = document.createElement('div');
    wrap.className = 'chat-settings';

    /// 数值项使用自绘下拉（按钮 + openMenu），选项表在渲染时登记。
    const pickers = [];
    // `scope`：值写回哪一份设置。弹幕项走 `danmaku`，SC 这类播放项走 `player`。
    const picker = (id, key, choices, numeric = true, scope = 'danmaku') => {
      pickers.push({ id, key, choices, numeric, scope });
      const current = choices.find((item) => item.selected) || choices[0];
      return `<button type="button" class="chat-setting-select" id="${id}" data-value="${escapeHtml(String(current.value))}" aria-haspopup="menu"><span class="chat-setting-value">${escapeHtml(current.label)}</span>${icon('chevronDown', 13)}</button>`;
    };

    wrap.innerHTML = `
      <div class="chat-settings-group">
        <h4>弹幕设置</h4>
        <div class="chat-setting-row"><span>弹幕开关</span><button class="switch" id="cs-enabled" aria-checked="${S.session.danmakuEnabled}"></button></div>
        <div class="chat-setting-row"><span>弹幕表情</span><button class="switch" id="cs-emoji" aria-checked="${config.emoji !== false}"></button></div>
        <div class="chat-setting-row"><span>大表情大小</span>${picker('cs-big-emoji', 'bigEmojiLines', presetChoices(CS_PRESETS.bigEmoji, config.bigEmojiLines, (value) => `${value} 行`))}</div>
        <div class="chat-setting-row"><span>不透明度</span>${picker('cs-opacity', 'opacity', presetChoices(CS_PRESETS.opacity, config.opacity, (value) => `${value}%`))}</div>
        <div class="chat-setting-row"><span>显示区域</span>${picker('cs-area', 'area', presetChoices(CS_PRESETS.area, config.area, (value) => `${value}%`))}</div>
        <div class="chat-setting-row"><span>显示行数</span>${picker('cs-lines', 'lines', presetChoices(CS_PRESETS.lines, config.lines, (value) => `${value} 行`))}</div>
        <div class="chat-setting-row"><span>字体大小</span>${picker('cs-font', 'font', presetChoices(CS_PRESETS.font, config.font, (value) => `${value} px`))}</div>
        ${IS_MOBILE ? '' : `<div class="chat-setting-row"><span>字体</span><button type="button" class="chat-setting-select" id="cs-font-family" aria-haspopup="dialog"><span class="chat-setting-value"${config.fontFamily ? ` style="font-family:'${escapeHtml(config.fontFamily)}'"` : ''}>${escapeHtml(config.fontFamily || '跟随界面')}</span>${icon('chevronDown', 13)}</button></div>`}
        <div class="chat-setting-row"><span>字体粗细</span>${picker('cs-weight', 'weight', fixedChoices([[300, '极细'], [400, '很细'], [500, '正常'], [600, '小粗'], [700, '偏粗'], [800, '很粗'], [900, '极粗']], config.weight))}</div>
        <div class="chat-setting-row"><span>滚动速度</span>${picker('cs-speed', 'speed', presetChoices(CS_PRESETS.speed, config.speed, (value) => `${value} 秒`))}</div>
        <div class="chat-setting-row"><span>弹幕描边</span><button class="switch" id="cs-stroke" aria-checked="${config.stroke}"></button></div>
        <div class="chat-setting-row"><span>描边宽度</span>${picker('cs-stroke-width', 'strokeWidth', presetChoices(CS_PRESETS.strokeWidth, config.strokeWidth, (value) => `${value} px`))}</div>
        <div class="chat-setting-row"><span>顶部边距</span>${picker('cs-safe-top', 'safeTop', presetChoices(CS_PRESETS.safe, config.safeTop, (value) => `${value} px`))}</div>
        <div class="chat-setting-row"><span>底部边距</span>${picker('cs-safe-bottom', 'safeBottom', presetChoices(CS_PRESETS.safe, config.safeBottom, (value) => `${value} px`))}</div>
        <div class="chat-setting-row"><span>性能档位</span>${picker('cs-perf', 'perf', fixedChoices(PERF_OPTIONS.map((option) => [option.value, option.label]), config.perf), false)}</div>
        <div class="chat-setting-row"><span>帧率上限</span>${picker('cs-fps', 'fps', fixedChoices(FPS_OPTIONS.map((option) => [option.value, option.label]), config.fps))}</div>
        <p class="chat-settings-note">修改会立即保存并作用于当前弹幕；弹幕轨道按实际位置避让，不叠字。切换性能档位会重建渲染器，屏上的弹幕会被清掉。</p>
      </div>
      <div class="chat-settings-group">
        <h4>屏蔽设置</h4>
        <div class="chat-setting-row"><span>启用屏蔽</span><button class="switch" id="cs-block" aria-checked="${config.block}"></button></div>
        <label class="chat-setting-field"><span>关键词屏蔽</span><textarea class="chat-setting-textarea" id="cs-block-keywords" placeholder="每行一个关键词">${escapeHtml(config.blockKeywords || '')}</textarea></label>
        <div class="chat-setting-row"><span>重复过滤</span><button class="switch" id="cs-dedupe" aria-checked="${config.dedupe}"></button></div>
        <div class="chat-setting-row"><span>过滤模式</span>${picker('cs-dedupe-mode', 'dedupeMode', fixedChoices([['content', '按内容'], ['user', '按用户'], ['strict', '刷屏严格']], config.dedupeMode), false)}</div>
        <div class="chat-setting-row"><span>过滤窗口</span>${picker('cs-dedupe-window', 'dedupeWindow', presetChoices(CS_PRESETS.dedupeWindow, config.dedupeWindow, (value) => `${value} 秒`))}</div>
        <div class="chat-setting-row"><span>过滤步长</span>${picker('cs-dedupe-step', 'dedupeStep', presetChoices(CS_PRESETS.dedupeStep, config.dedupeStep, (value) => `${value} 条`))}</div>
      </div>
      <div class="chat-settings-group">
        <h4>SC 设置</h4>
        <div class="chat-setting-row"><span>到期自动消失</span><button class="switch" id="cs-sc-auto" aria-checked="${state.settings.player.superChatAutoRemove}"></button></div>
        <div class="chat-setting-row"><span>左下角浮动显示</span><button class="switch" id="cs-sc-float" aria-checked="${state.settings.player.superChatOverlay}"></button></div>
        <div class="chat-setting-row"><span>浮动卡默认折叠</span><button class="switch" id="cs-sc-fold" aria-checked="${state.settings.player.superChatFold !== false}"></button></div>
        <div class="chat-setting-row"><span>浮动时长均衡</span><button class="switch" id="cs-sc-balance" aria-checked="${state.settings.player.superChatBalance !== false}"></button></div>
        <div class="chat-setting-row"><span>最长停留</span>${picker('cs-sc-max', 'superChatMax', fixedChoices(SC_FLOAT_MAX_CHOICES, state.settings.player.superChatMax || SC_FLOAT_MAX_DEFAULT), true, 'player')}</div>
        <p class="chat-settings-note">「浮动卡默认折叠」只决定新卡的初始状态，两种状态下都能点头部来回切；「浮动时长均衡」开着时只看金额，停留时间落在 8 秒～上限之间（金额越高越久），关掉则按平台给的到期时间。浮动卡上的 × 只把卡片从视频上撤下，SC 页签那条仍在「正在显示」里，要点它自己的 × 才进历史。</p>
      </div>`;
    target.appendChild(wrap);

    const bindSwitch = (id, key) => {
      const button = wrap.querySelector(`#${id}`);
      button.addEventListener('click', () => {
        const value = button.getAttribute('aria-checked') !== 'true';
        button.setAttribute('aria-checked', String(value));
        setConfig(key, value);
      });
    };
    // 点按钮弹菜单，选完写回按钮与 config；按钮的 data-value 为当前值。
    for (const { id, key, choices, numeric, scope } of pickers) {
      const button = wrap.querySelector(`#${id}`);
      const label = button.querySelector('.chat-setting-value');
      // 数值项的转换和写入在菜单回调里做一次，两个 scope 只在这里分岔。
      const write = (raw) => {
        const value = numeric ? Number(raw) : raw;
        if (scope === 'player') setPlayerConfig(key, value);
        else setConfig(key, value);
      };
      button.addEventListener('click', () => {
        const value = numeric ? Number(button.dataset.value) : button.dataset.value;
        openMenu(
          button,
          choices.map((item) => ({
            label: item.label,
            active: item.value === value,
            onClick: () => {
              button.dataset.value = String(item.value);
              label.textContent = item.label;
              write(item.value);
            },
          }))
        );
      });
    }
    const bindTextarea = (id, key) => {
      const area = wrap.querySelector(`#${id}`);
      area.addEventListener('input', () => setConfig(key, area.value));
    };

    // 字体：打开与设置页同一个选择浮层，选完立即写回并重建弹幕层。
    const fontButton = wrap.querySelector('#cs-font-family');
    if (fontButton) {
      const fontValue = fontButton.querySelector('.chat-setting-value');
      fontLabelOf(config.fontFamily, '跟随界面').then((text) => {
        fontValue.textContent = text;
      });
      fontButton.addEventListener('click', () => {
        openFontPicker({
          current: config.fontFamily || '',
          followLabel: '跟随界面',
          onPick: (name) => {
            fontValue.style.fontFamily = name ? `"${name}"` : '';
            fontValue.textContent = name || '跟随界面';
            fontLabelOf(name, '跟随界面').then((text) => {
              fontValue.textContent = text;
            });
            setConfig('fontFamily', name);
          },
        });
      });
    }

    bindSwitch('cs-enabled', 'enabled');
    bindSwitch('cs-emoji', 'emoji');
    bindSwitch('cs-stroke', 'stroke');
    bindSwitch('cs-block', 'block');
    bindTextarea('cs-block-keywords', 'blockKeywords');
    bindSwitch('cs-dedupe', 'dedupe');
    const bindPlayerSwitch = (id, key) => {
      const button = wrap.querySelector(`#${id}`);
      button.addEventListener('click', () => {
        const value = button.getAttribute('aria-checked') !== 'true';
        button.setAttribute('aria-checked', String(value));
        setPlayerConfig(key, value);
      });
    };
    bindPlayerSwitch('cs-sc-auto', 'superChatAutoRemove');
    bindPlayerSwitch('cs-sc-float', 'superChatOverlay');
    bindPlayerSwitch('cs-sc-fold', 'superChatFold');
    bindPlayerSwitch('cs-sc-balance', 'superChatBalance');
  }
  function setPlayerConfig(key, value) {
    state.settings.player[key] = value;
    saveSettings();
    if (key === 'superChatAutoRemove') {
      for (const entry of S.session.scMessages) {
        if (value) S.scheduleScRemoval(entry);
        else S.clearScTimer(entry);
      }
    }
    if (key === 'superChatOverlay' || key === 'superChatFold') S.renderScOverlay();
    // 时长这两项要重排屏上每条的撤下时间：刚打开均衡化时，正在挂的贵 SC 也要立刻收。
    if (key === 'superChatBalance' || key === 'superChatMax') {
      for (const entry of S.session.scMessages) S.scheduleScFloatHide(entry);
      S.renderScOverlay();
    }
  }
  function setConfig(key, value) {
    state.settings.danmaku[key] = value;
    if (key === 'enabled') {
      // 开关统一走 setDanmakuEnabled()，与底部控件保持同步。
      S.setDanmakuEnabled(value);
      return;
    }
    saveSettings();
    // 表情开关只影响后续渲染，聊天栏需重画才有即时效果。
    if (key === 'emoji' && S.session.tab === 'chat') renderChatTab();
    // 大表情档位改动需单独推一次聊天栏的 CSS 变量。
    if (key === 'bigEmojiLines') S.applyBigEmojiSize(value);

    // 其余参数交给弹幕层；仅字号变化需要重建实例。
    S.danmaku?.update(state.settings.danmaku);
    // 边距变化会改变容器尺寸，弹幕层自己会感知并重排。
    if (['opacity', 'lines', 'area', 'font', 'fontFamily', 'weight', 'stroke', 'strokeWidth', 'safeTop', 'safeBottom'].includes(key)) {
      S.applyDanmakuStyle();
    }
  }
  function chatGapToBottom() {
    return S.chatList.scrollHeight - S.chatList.scrollTop - S.chatList.clientHeight;
  }
  function updateChatToBottom() {
    // 只有「聊天」标签页有底部可言，SC / 关注 / 设置页不显示这个按钮。
    const show = S.session.tab === 'chat' && chatGapToBottom() > S.CHAT_BUTTON_GAP;
    S.chatToBottom.classList.toggle('is-shown', show);
  }
  function scrollChatToBottom() {
    S.chatStick = true;
    // 窗口没覆盖到末尾时直接重画到最新位置，滚过去只会停在未渲染的空区。
    if (S.windowEnd < S.session.messages.length) {
      S.paintChatWindow({ bottom: true });
      return;
    }
    S.chatList.scrollTop = S.chatList.scrollHeight;
    updateChatToBottom();
  }
  function chatDirection(tab) {
    const from = S.CHAT_TABS.indexOf(S.session.tab);
    const to = S.CHAT_TABS.indexOf(tab);
    if (from < 0 || to < 0 || from === to) return '';
    return to > from ? 'left' : 'right';
  }
  function neighbourChatTab(direction) {
    const index = S.CHAT_TABS.indexOf(S.session.tab);
    if (index < 0) return '';
    return S.CHAT_TABS[index + (direction === 'left' ? 1 : -1)] || '';
  }
  function chatSlideApply(dx, ms) {
    const { peek, width, sign } = S.chatSlide;
    const transition = ms ? `transform ${ms}ms var(--ease)` : 'none';
    S.chatPane.style.transition = transition;
    peek.style.transition = transition;
    S.chatPane.style.transform = `translateX(${dx}px)`;
    // 预览层贴在当前层的外侧：左划从右边进来，右划从左边。
    peek.style.transform = `translateX(${sign * width + dx}px)`;
  }
  function chatSlideRelease() {
    const { peek } = S.chatSlide;
    S.chatPane.style.transition = '';
    S.chatPane.style.transform = '';
    S.chatPane.style.willChange = '';
    peek.remove();
    S.chatSlide = null;
  }
  function chatSlideBegin(tab, direction) {
    if (S.chatSlide) return false;
    const width = S.chatList.clientWidth;
    if (!width) return false;
    const peek = document.createElement('div');
    peek.className = 'chat-peek';
    peek.style.height = `${S.chatList.clientHeight}px`;
    peek.style.top = `${S.chatList.scrollTop}px`;
    const inner = document.createElement('div');
    inner.className = 'chat-pane';
    peek.appendChild(inner);
    renderChatTab(inner, tab, { scroll: false });
    S.chatList.appendChild(peek);
    S.chatPane.style.willChange = 'transform';
    S.chatSlide = { peek, inner, tab, width, sign: direction === 'left' ? 1 : -1 };
    chatSlideApply(0, 0);
    return true;
  }
  function chatSlideMove(dx) {
    if (!S.chatSlide) return;
    const { width } = S.chatSlide;
    const clamped = Math.abs(dx) <= width ? dx : Math.sign(dx) * (width + (Math.abs(dx) - width) * 0.35);
    S.chatSlide.peek.style.top = `${S.chatList.scrollTop}px`;
    chatSlideApply(clamped, 0);
  }
  function chatSlideSettle(commit) {
    if (!S.chatSlide) return;
    const { sign, width, inner, tab } = S.chatSlide;
    const ms = motionDelay(S.CHAT_SETTLE_MS);
    chatSlideApply(commit ? -sign * width : 0, ms);
    const done = () => {
      if (!S.chatSlide) return;
      chatSlideRelease();
      if (!commit) return;
      applyChatTab(tab);
      if (tab === 'chat') {
        // 预览层是窗口的一份拷贝，搬回来时按当前消息重画到最新位置。
        S.paintChatWindow({ bottom: true });
      } else {
        // 内容已经在预览层里画好，直接搬进来，不重画也不会闪。
        S.chatPane.replaceChildren(...inner.childNodes);
      }
      S.chatList.scrollTop = tab === 'chat' ? S.chatList.scrollHeight : 0;
      updateChatToBottom();
    };
    if (ms) setTimeout(done, ms);
    else done();
  }
  function applyChatTab(tab) {
    S.session.tab = tab;
    for (const button of S.page.querySelectorAll('.chat-tab')) {
      button.classList.toggle('active', button.dataset.tab === tab);
    }
    syncChatTabUnderline();
    updateComposer();
  }
  function setChatTab(tab, options = {}) {
    if (tab === S.session.tab) return;
    const direction = chatDirection(tab);
    if (options.slide && direction && currentMotion() !== 'off' && chatSlideBegin(tab, direction)) {
      // 先让起始位移落一帧，过渡才有起点。
      requestAnimationFrame(() => chatSlideSettle(true));
      return;
    }
    applyChatTab(tab);
    renderChatTab(S.chatPane, tab);
  }
  function syncChatTabUnderline() {
    const active = S.page.querySelector('.chat-tab.active');
    if (!S.chatTabUnderline || !active) return;
    // 左右各缩 22%，色条略长于文字。
    const inset = active.offsetWidth * 0.22;
    if (!S.chatTabUnderlineReady) S.chatTabUnderline.style.transition = 'none';
    S.chatTabUnderline.style.width = `${Math.max(0, active.offsetWidth - inset * 2)}px`;
    S.chatTabUnderline.style.transform = `translateX(${active.offsetLeft + inset}px)`;
    if (!S.chatTabUnderlineReady) {
      // 首次定位不要动画，否则进房间时会看到色条从左边滑过来。
      void S.chatTabUnderline.offsetWidth;
      S.chatTabUnderline.style.transition = '';
      S.chatTabUnderlineReady = true;
    }
  }
  function updateComposer() {
    const enabled = Boolean(state.settings.danmaku.sendEnabled);
    const visible = enabled && S.session.tab === 'chat';
    S.composer.classList.toggle('hidden', !visible);
  }
  async function submitDanmaku(event) {
    event?.preventDefault();
    const text = S.chatInput.value.trim();
    if (!text || S.session.sendingDanmaku) return;
    S.session.sendingDanmaku = true;
    S.composer.classList.add('is-sending');
    try {
      await api.sendDanmaku(S.session.key, text);
      S.chatInput.value = '';
      toast('弹幕已发送');
    } catch (error) {
      toast(`发送失败：${error}`);
    } finally {
      S.session.sendingDanmaku = false;
      S.composer.classList.remove('is-sending');
      if (!S.session.destroyed) S.chatInput.focus();
    }
  }
  Object.assign(S, { placeholder, chatPlaceholderText, refreshChatPlaceholder, refreshRoomFollowStatus, renderChatTab, renderChatSettings, setPlayerConfig, setConfig, chatGapToBottom, updateChatToBottom, scrollChatToBottom, chatDirection, neighbourChatTab, chatSlideApply, chatSlideRelease, chatSlideBegin, chatSlideMove, chatSlideSettle, applyChatTab, setChatTab, syncChatTabUnderline, updateComposer, submitDanmaku });
}

export function initChatTabs(S) {

  /// 聊天栏空态文案，需随弹幕连接状态更新。

  /// 状态变化时就地改占位文案（不整页重绘，免得把滚动位置和输入框弄乱）。


  /// 画某个页签的内容到 target（默认当前内容层）。
  /// options.scroll 为 false 时只画内容、不动滚动，供横滑时预渲染相邻页签。




  // ------------------------------------------------------------ 回到底部

  // 往上翻历史时新弹幕还在往下堆，底部会越来越远，给一个悬浮按钮直接跳回去。
  S.CHAT_PIN_GAP = 80; // 滚动后距底这么近就恢复跟随，新消息自动跟着滚
  S.CHAT_BUTTON_GAP = 160; // 拉开这么远才浮出按钮，免得轻微滚动就一直闪




  // ------------------------------------------------------------ 聊天栏翻页

  // 四个页签的固定顺序，决定横滑方向与相邻页。
  S.CHAT_TABS = ['chat', 'sc', 'follow', 'settings'];
  S.CHAT_SETTLE_MS = 220;
  S.chatSlide = null;


  /// 相邻页签：left 是下一个。



  /// 开一层聊天栏翻页：目标页签先画进侧边的预览层，点开时直接滑到位。


  /// 收尾：提交时把预览层的内容整块换进来，回弹就丢掉。

  /// 只改状态与视觉，不碰内容。

  /// options.slide：点标签时走一次滑动；横滑手势自己开层。

  // 标签下方的主色条，切换标签或计数变化时重新量宽度。
  S.chatTabUnderline = S.page.querySelector('.chat-tab-underline');
  S.chatTabUnderlineReady = false;

  // 容器尺寸变化时重新定位色条：ResizeObserver + resize/orientationchange，带 debounce。
  S.chatTabsBox = S.page.querySelector('#chat-tabs');
  S.chatUnderlineTimer = 0;
  S.onChatUnderlineResize = () => {
    clearTimeout(S.chatUnderlineTimer);
    S.chatUnderlineTimer = setTimeout(() => {
      if (S.chatTabsBox?.offsetWidth) S.syncChatTabUnderline();
    }, 120);
  };
  window.addEventListener('resize', S.onChatUnderlineResize);
  window.addEventListener('orientationchange', S.onChatUnderlineResize);
  S.chatTabsObserver = null;
  if (typeof ResizeObserver === 'function' && S.chatTabsBox) {
    S.chatTabsObserver = new ResizeObserver(S.onChatUnderlineResize);
    S.chatTabsObserver.observe(S.chatTabsBox);
  }

  // 发送框仅在「聊天」标签且允许发送时显示。

  // 发送纯文本弹幕，失败原因原样提示。

  // ------------------------------------------------------------ 竖屏画面尺寸

  /// 手机竖屏：舞台高度 = min(按视频比例撑满的高度, 可用高度)，宽度始终 100%。
  /// 聊天区未折叠时预留 220px（矮屏按 35%）。
  S.MOBILE_CHAT_RESERVE = 220;

}
