// 聊天页签、设置面板与发送框。
import { api } from '../data/api.js';
import { FPS_OPTIONS, PERF_OPTIONS, DANMAKU_SPEED_OPTIONS, RENDERER_MAP, TEX_CACHE_MAP } from '../danmaku/config.js';
import { icon, PLATFORM_META } from '../ui/icons.js';
import { IS_MOBILE } from '../core/platform.js';
import { openFontPicker, fontLabelOf } from '../ui/font-picker.js';
import { followStatusOf, loadFollow, saveSettings, state } from '../data/store/index.js';
import { followSorter } from '../cards/follow-sort.js';
import { refreshFollowStatus } from '../cards/follow-refresh.js';
import { avatarHtml, bindImageFallback, btn, confirmDialog, escapeHtml, openMenu, openModal, toast } from '../ui/components.js';
import { segGroup, createNavUnderline } from '../ui/controls/index.js';
import { currentMotion, motionDelay } from '../core/motion.js';
import { presetChoices, fixedChoices } from './format.js';
import { blockKeywordsOf, openBlockKeywordsDialog } from '../ui/block-keywords.js';
import { applyRepeatSwitch } from '../danmaku/repeat.js';
import { skeletonChat } from '../ui/skeleton.js';
import * as cfg from './config.js';
const { SC_FLOAT_MAX_CHOICES, SC_FLOAT_MAX_DEFAULT, CS_PRESETS, MESSAGE_LIMIT_OPTIONS } = cfg;

export function registerChatTabs(S) {
  // 关注列表的排序函数；观看统计跟着这一份缓存。
  const sortFollows = followSorter();

  /// 聊天区骨架：刚进房还没到弹幕时占位，第一条消息到达由 flushChatLines 换掉。
  function showChatSkeleton() {
    if (S.session.tab !== 'chat' || S.session.messages.length) return;
    const pane = S.chatPane;
    if (pane.querySelector('.chat-skeleton')) return;
    pane.querySelector('.chat-placeholder')?.remove();
    pane.appendChild(skeletonChat(8));
    // 冷清的房间不能一直挂着骨架：到点换回占位说明。
    setTimeout(() => {
      const box = pane.querySelector('.chat-skeleton');
      if (!box || S.session.messages.length) return;
      box.replaceWith(placeholder(chatPlaceholderText(), 'danmaku'));
    }, 6000);
  }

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
  /// 刷新关注直播状态。target 是列表容器；弹窗里的列表用它自己的重画函数。
  async function refreshRoomFollowStatus(target = S.chatPane, repaint) {
    if (S.session.followRefreshing || !loadFollow().length) return;
    S.session.followRefreshing = true;
    const button = target.querySelector('#chat-follow-refresh');
    button?.classList.add('is-loading');
    try {
      await refreshFollowStatus();
    } catch (error) {
      toast(`刷新失败：${error}`, 'error');
      return;
    } finally {
      S.session.followRefreshing = false;
      button?.classList.remove('is-loading');
    }
    // 聊天区的列表跟着页签走；弹窗里的只在还开着时重画。
    if (target === S.chatPane) {
      if (S.session.tab === 'follow') renderChatTab();
    } else if (target.isConnected) {
      repaint?.();
    }
    toast('关注直播状态已刷新', 'success');
  }
  /// 关注列表：只列确认在直播的关注，排序与关注页一致。
  /// options.onPick 用于弹窗里点卡片：先关弹窗再进房间。
  function renderChatFollow(target = S.chatPane, options = {}) {
    const paint = () => {
      target.replaceChildren();
      const all = loadFollow();
      const follows = sortFollows(all.filter((item) => followStatusOf(item) === 'live'));
      const toolbar = document.createElement('div');
      toolbar.className = 'chat-follow-toolbar';
      toolbar.innerHTML = `<span>${follows.length} 位正在直播</span>${btn({ label: '刷新状态', small: true, nav: true, icon: 'refresh', iconSize: 13, id: 'chat-follow-refresh' })}`;
      toolbar.querySelector('#chat-follow-refresh').addEventListener('click', () => refreshRoomFollowStatus(target, paint));
      target.appendChild(toolbar);
      if (!follows.length) {
        const text = !all.length
          ? '你还没有关注其他主播'
          : all.some((item) => followStatusOf(item) === 'unknown')
            ? '关注的主播状态还没确认，点「刷新状态」获取'
            : '关注的主播都还没开播';
        target.appendChild(placeholder(text, 'follow'));
        return;
      }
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
        card.addEventListener('click', () => {
          if (options.onPick) options.onPick(item);
          else S.ctx.openRoom(item.platform, item.room_id);
        });
        grid.appendChild(card);
      }
      target.appendChild(grid);
      bindImageFallback(grid);
    };
    paint();
  }
  /// 顶栏关注按钮：非全屏切到聊天区的关注页签，全屏用弹窗居中显示。
  function openFollowList() {
    if (S.isPlayerFullscreen()) {
      const body = document.createElement('div');
      body.className = 'room-follow-modal';
      const modal = openModal({ title: '关注列表', subtitle: '正在直播', width: 460, body });
      renderChatFollow(body, {
        onPick: (item) => {
          modal.close();
          S.ctx.openRoom(item.platform, item.room_id);
        },
      });
      return;
    }
    S.setChatCollapsed(false);
    S.setChatTab('follow');
  }
  /// 翻页预览用的聊天快照：只画末尾一屏，不改主层、窗口状态与滚动位置。
  /// 聊天页签之外时聊天行的 DOM 已经被别的页签覆盖，滑过去要自己造这段。
  function buildChatSnapshot(target) {
    if (!S.session.messages.length) {
      target.replaceChildren(placeholder(chatPlaceholderText(), 'danmaku'));
      return;
    }
    const viewport = S.chatList.clientHeight || 480;
    let start = S.session.messages.length;
    let filled = 0;
    while (start > 0 && filled < viewport) {
      start -= 1;
      filled += S.rowHeightAt(start);
    }
    target.classList.add('chat-pane-snapshot');
    target.replaceChildren(
      ...S.session.messages.slice(start).map((message) => S.buildChatLine(message))
    );
  }
  /// options.scroll 为 false 时只画内容、不动滚动，供横滑时预渲染相邻页签。
  function renderChatTab(target = S.chatPane, tab = S.session.tab, options = {}) {
    // 记录滚动位置，重渲染后还原。
    const keepScroll = S.chatList.scrollTop;
    // 只有重画当前层才作废攒着的聊天行；横滑时预渲染邻页不影响正在显示的聊天。
    if (options.scroll !== false) {
      S.cancelChatFlush();
      // 换标签页或重画时先收起悬浮按钮，聊天页画完再按位置决定显隐。
      S.chatToBottom.classList.remove('is-shown');
    }
    // 从这里开始整表重画；聊天页签只重画窗口，SC / 关注 / 设置都是短列表。
    target.innerHTML = '';
    if (tab === 'chat') {
      if (target !== S.chatPane) {
        if (S.session.tab === 'chat') {
          // 当前就是聊天页：抄一份当前窗口，滑过去时内容与原来一致。
          target.replaceChildren(...[...S.chatPane.childNodes].map((node) => node.cloneNode(true)));
        } else {
          buildChatSnapshot(target);
        }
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
      nav.appendChild(
        segGroup({
          small: true,
          label: 'SC 视图',
          active: S.session.scView,
          items: [
            { value: 'active', label: '正在显示', count: S.session.scMessages.length },
            { value: 'history', label: '历史', count: S.session.scHistory.length },
          ],
          onPick: (view) => {
            S.session.scView = view;
            renderChatTab();
          },
        })
      );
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
      renderChatFollow(target);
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
      return `<button type="button" class="select-btn small chat-setting-select" id="${id}" data-value="${escapeHtml(String(current.value))}" aria-haspopup="menu"><span class="chat-setting-value">${escapeHtml(current.label)}</span>${icon('chevronDown', 13)}</button>`;
    };

    /// 面板与设置页共用同一套行结构：标题与说明在左，控件靠右。
    const row = ({ id = '', title, desc = '', control = '', clickable = false }) => `
      <div class="setting-row${clickable ? ' clickable' : ''}"${id ? ` id="${id}"` : ''}>
        <div class="setting-info">
          <div class="setting-title">${title}</div>
          ${desc ? `<div class="setting-desc">${desc}</div>` : ''}
        </div>
        <div class="setting-control">${control}</div>
      </div>`;
    const group = (label, rows) =>
      `<div class="settings-group-label">${label}</div><div class="settings-group">${rows.join('')}</div>`;

    wrap.innerHTML = [
      group('弹幕显示', [
        row({ title: '弹幕开关', desc: '修改立即保存并作用于当前弹幕；轨道按实际位置避让，不叠字。', control: `<button class="switch" id="cs-enabled" aria-checked="${S.session.danmakuEnabled}"></button>` }),
        row({ title: '显示区域', control: picker('cs-area', 'area', presetChoices(CS_PRESETS.area, config.area, (value) => `${value}%`)) }),
        row({ title: '显示几行', control: picker('cs-lines', 'lines', presetChoices(CS_PRESETS.lines, config.lines, (value) => `${value} 行`)) }),
        row({ title: '显示弹幕表情', desc: '关闭后按带中括号的表情代码显示；Unicode emoji 不受影响', control: `<button class="switch" id="cs-emoji" aria-checked="${config.emoji !== false}"></button>` }),
        row({ title: '大表情大小', control: picker('cs-big-emoji', 'bigEmojiLines', presetChoices(CS_PRESETS.bigEmoji, config.bigEmojiLines, (value) => `${value} 行`)) }),
        row({ title: '滚动速度', control: picker('cs-speed', 'speed', fixedChoices(DANMAKU_SPEED_OPTIONS.map(({ value, label }) => [value, label]), config.speed), false) }),
        row({ title: '不透明度', control: picker('cs-opacity', 'opacity', presetChoices(CS_PRESETS.opacity, config.opacity, (value) => `${value}%`)) }),
        row({ title: '字体大小', control: picker('cs-font', 'font', presetChoices(CS_PRESETS.font, config.font, (value) => `${value} px`)) }),
        ...(IS_MOBILE ? [] : [row({ title: '字体', control: `<button type="button" class="select-btn small chat-setting-select" id="cs-font-family" aria-haspopup="dialog"><span class="chat-setting-value"${config.fontFamily ? ` style="font-family:'${escapeHtml(config.fontFamily)}'"` : ''}>${escapeHtml(config.fontFamily || '跟随界面')}</span>${icon('chevronDown', 13)}</button>` })]),
        row({ title: '字体粗细', control: picker('cs-weight', 'weight', fixedChoices([[300, '极细'], [400, '很细'], [500, '正常'], [600, '小粗'], [700, '偏粗'], [800, '很粗'], [900, '极粗']], config.weight)) }),
        row({ title: '弹幕描边', control: `<button class="switch" id="cs-stroke" aria-checked="${config.stroke}"></button>` }),
        row({ title: '描边宽度', control: picker('cs-stroke-width', 'strokeWidth', presetChoices(CS_PRESETS.strokeWidth, config.strokeWidth, (value) => `${value} px`)) }),
        row({ title: '帧率上限', control: picker('cs-fps', 'fps', fixedChoices(FPS_OPTIONS.map((option) => [option.value, option.label]), config.fps)) }),
        row({ title: '顶部安全边距', control: picker('cs-safe-top', 'safeTop', presetChoices(CS_PRESETS.safe, config.safeTop, (value) => `${value} px`)) }),
        row({ title: '底部安全边距', control: picker('cs-safe-bottom', 'safeBottom', presetChoices(CS_PRESETS.safe, config.safeBottom, (value) => `${value} px`)) }),
      ]),
      group('性能', [
        row({ title: '性能档位', control: picker('cs-perf', 'perf', fixedChoices(PERF_OPTIONS.map((option) => [option.value, option.label]), config.perf), false) }),
        row({ title: '排队等待上限', control: picker('cs-queue-wait', 'queueWait', presetChoices(CS_PRESETS.queueWait, config.queueWait, (value) => `${(value / 1000).toFixed(1)} 秒`)) }),
        row({ title: '渲染后端', control: picker('cs-renderer', 'renderer', fixedChoices(Object.entries(RENDERER_MAP), config.renderer), false) }),
        row({ title: '位图缓存', control: picker('cs-tex-cache', 'texCache', fixedChoices(Object.entries(TEX_CACHE_MAP), config.texCache)) }),
      ]),
      group('发送弹幕', [
        row({ title: '本地弹幕', desc: '打开后所有平台的聊天栏底部都有输入框，发出的内容只在本机显示，不会发到平台。', control: `<button class="switch" id="cs-local" aria-checked="${config.localSend === true}"></button>` }),
      ]),
      group('弹幕屏蔽', [
        row({ title: '启用弹幕屏蔽', desc: '关闭后，关键词屏蔽会暂时失效', control: `<button class="switch" id="cs-block" aria-checked="${config.block}"></button>` }),
        row({
          id: 'cs-block-keywords-row',
          title: '关键词屏蔽',
          desc: '弹幕内容包含其中任意一个词就不显示',
          clickable: true,
          control: `<span class="value-text" id="cs-block-keywords-value"></span><span class="chev">${icon('chevron', 17)}</span>`,
        }),
      ]),
      group('重复弹幕', [
        row({
          id: 'cs-merge-row',
          title: '重复弹幕合并',
          desc: '同一条弹幕在屏上只留一条，尾部标 ×N 并随新消息增长；与重复过滤互斥，开启时判定模式、判定窗口与过滤步长都不生效',
          control: `<button class="switch" id="cs-merge" aria-checked="${config.merge}"></button>`,
        }),
        row({
          id: 'cs-dedupe-row',
          title: '重复过滤',
          desc: '窗口内重复到第 N 条起直接丢弃，不上屏；与重复弹幕合并互斥',
          control: `<button class="switch" id="cs-dedupe" aria-checked="${config.dedupe}"></button>`,
        }),
        row({ id: 'cs-dedupe-mode-row', title: '判定模式', desc: '按内容只比正文，按用户只比昵称；重复弹幕合并固定按内容合并', control: picker('cs-dedupe-mode', 'dedupeMode', fixedChoices([['content', '按内容'], ['user', '按用户']], config.dedupeMode), false) }),
        row({ id: 'cs-dedupe-window-row', title: '判定窗口', desc: '重复判定的时间范围，超出后重新计数', control: picker('cs-dedupe-window', 'dedupeWindow', presetChoices(CS_PRESETS.dedupeWindow, config.dedupeWindow, (value) => `${value} 秒`)) }),
        row({ id: 'cs-dedupe-step-row', title: '过滤步长', desc: '窗口内重复到第几条开始丢，2 表示第二条就丢', control: picker('cs-dedupe-step', 'dedupeStep', presetChoices(CS_PRESETS.dedupeStep, config.dedupeStep, (value) => `${value} 条`)) }),
      ]),
      group('聊天区', [
        row({
          title: '聊天记录上限',
          desc: '本次进房保留的消息条数，翻记录时用；超出后成批丢弃最早的',
          control: picker('cs-max-messages', 'maxMessages', fixedChoices(MESSAGE_LIMIT_OPTIONS.map((value) => [value, value >= 10000 ? `${value / 10000} 万条` : `${value} 条`]), state.settings.chat?.maxMessages), true, 'chat'),
        }),
      ]),
      group('SC 设置', [
        row({ title: '到期自动消失', control: `<button class="switch" id="cs-sc-auto" aria-checked="${state.settings.player.superChatAutoRemove}"></button>` }),
        row({ title: '左下角浮动显示', desc: '画面上的 × 只撤下那张卡；SC 页签里的 × 会同时撤下并归档。', control: `<button class="switch" id="cs-sc-float" aria-checked="${state.settings.player.superChatOverlay}"></button>` }),
        row({ title: '浮动卡默认折叠', desc: '只决定新卡的初始状态，两种状态下都能点头部来回切。', control: `<button class="switch" id="cs-sc-fold" aria-checked="${state.settings.player.superChatFold !== false}"></button>` }),
        row({ title: '浮动时长均衡', desc: '开启时按金额独立计时（8 秒～上限，金额越高越久），SC 页签归档不影响它；关掉则跟随平台到期时间。', control: `<button class="switch" id="cs-sc-balance" aria-checked="${state.settings.player.superChatBalance !== false}"></button>` }),
        row({ title: '最长停留', desc: '均衡开启时的计时上限，金额最高的卡也停到这里为止。', control: picker('cs-sc-max', 'superChatMax', fixedChoices(SC_FLOAT_MAX_CHOICES, state.settings.player.superChatMax || SC_FLOAT_MAX_DEFAULT), true, 'player') }),
      ]),
    ].join('');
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
        else if (scope === 'chat') setChatConfig(key, value);
        else setConfig(key, value);
      };
      button.addEventListener('click', () => {
        if (button.closest('.is-disabled')) return;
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
    // 每次打开本地弹幕都先确认一次：内容只在本机显示，容易误以为真发出去了。
    const localSwitch = wrap.querySelector('#cs-local');
    localSwitch.addEventListener('click', async () => {
      const next = localSwitch.getAttribute('aria-checked') !== 'true';
      if (next) {
        const ok = await confirmDialog({
          title: '开启本地弹幕',
          text: '发出去的内容只会出现在这台设备的弹幕层与聊天区，不会发送到平台，其他人看不到。纯本地娱乐功能，不含任何平台发送。',
          okLabel: '开启本地弹幕',
        });
        if (!ok) return;
      }
      localSwitch.setAttribute('aria-checked', String(next));
      setLocalSend(next);
    });
    // 关键词屏蔽在弹窗里编辑：右侧只显示已添加的数量。
    const keywordValue = wrap.querySelector('#cs-block-keywords-value');
    const paintKeywordCount = (items = blockKeywordsOf()) => {
      keywordValue.textContent = items.length ? `${items.length} 个` : '未设置';
    };
    paintKeywordCount();
    wrap.querySelector('#cs-block-keywords-row').addEventListener('click', () => {
      openBlockKeywordsDialog({ onChange: paintKeywordCount });
    });
    // 重复合并与重复过滤互斥：一个开启时另一个与它的窗口、步长都不可选。
    const setRowDisabled = (selector, off) => {
      const row = wrap.querySelector(selector);
      if (!row) return;
      row.classList.toggle('is-disabled', off);
      row.setAttribute('aria-disabled', String(off));
      for (const button of row.querySelectorAll('button')) button.disabled = off;
    };
    const syncRepeatRows = () => {
      const { merge, dedupe } = state.settings.danmaku;
      setRowDisabled('#cs-merge-row', Boolean(dedupe));
      setRowDisabled('#cs-dedupe-row', Boolean(merge));
      setRowDisabled('#cs-dedupe-mode-row', Boolean(merge));
      setRowDisabled('#cs-dedupe-window-row', Boolean(merge));
      setRowDisabled('#cs-dedupe-step-row', Boolean(merge));
    };
    const bindRepeatSwitch = (id, key) => {
      const button = wrap.querySelector(`#${id}`);
      button.addEventListener('click', () => {
        if (button.disabled) return;
        applyRepeatSwitch(key, button.getAttribute('aria-checked') !== 'true');
        wrap.querySelector('#cs-merge').setAttribute('aria-checked', String(state.settings.danmaku.merge));
        wrap.querySelector('#cs-dedupe').setAttribute('aria-checked', String(state.settings.danmaku.dedupe));
        syncRepeatRows();
        S.danmaku?.update(state.settings.danmaku);
      });
    };
    bindRepeatSwitch('cs-merge', 'merge');
    bindRepeatSwitch('cs-dedupe', 'dedupe');
    syncRepeatRows();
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
      for (const entry of S.session.scFloats) S.scheduleScFloatHide(entry);
      S.renderScOverlay();
    }
  }
  function setChatConfig(key, value) {
    state.settings.chat[key] = value;
    saveSettings();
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
    // 先锁住过渡再复位，主层不要从上一格滑回来。
    S.chatPane.style.transition = 'none';
    S.chatPane.style.transform = '';
    peek.remove();
    void S.chatPane.offsetWidth;
    S.chatPane.style.transition = '';
    S.chatPane.style.willChange = '';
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
    S.chatNav?.slide(0, chatTabElement(S.session.tab), chatTabElement(tab), 0);
    return true;
  }
  function chatSlideMove(dx) {
    if (!S.chatSlide) return;
    const { width, tab } = S.chatSlide;
    const clamped = Math.abs(dx) <= width ? dx : Math.sign(dx) * (width + (Math.abs(dx) - width) * 0.35);
    S.chatSlide.peek.style.top = `${S.chatList.scrollTop}px`;
    chatSlideApply(clamped, 0);
    // 下划线与顶栏一致，跟着手势走；夹在 0–1 之间。
    S.chatNav?.slide(Math.min(1, Math.abs(dx) / width), chatTabElement(S.session.tab), chatTabElement(tab), 0);
  }
  function chatSlideSettle(commit) {
    if (!S.chatSlide) return;
    const { sign, width, inner, tab } = S.chatSlide;
    const ms = motionDelay(S.CHAT_SETTLE_MS);
    chatSlideApply(commit ? -sign * width : 0, ms);
    S.chatNav?.slide(commit ? 1 : 0, chatTabElement(S.session.tab), chatTabElement(tab), ms);
    S.chatNav?.stop();
    const done = () => {
      if (!S.chatSlide) return;
      if (!commit) {
        chatSlideRelease();
        syncChatTabUnderline();
        return;
      }
      // 先把目标页签的内容画进主层，再撤预览层：否则主层先复位，
      // 会露出上一页一帧再换成新页。
      applyChatTab(tab);
      if (tab === 'chat') {
        S.paintChatWindow({ bottom: true });
      } else {
        // 内容已经在预览层里画好，直接搬进来，不重画也不会闪。
        S.chatPane.replaceChildren(...inner.childNodes);
      }
      S.chatList.scrollTop = tab === 'chat' ? S.chatList.scrollHeight : 0;
      updateChatToBottom();
      chatSlideRelease();
    };
    if (ms) setTimeout(done, ms);
    else done();
  }
  /// options.slide：点标签时走一次滑动；横滑手势自己开层。
  function applyChatTab(tab) {
    S.session.tab = tab;
    for (const button of S.page.querySelectorAll('.chat-tabs .nav-tab')) {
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
    S.chatNav?.refresh();
  }

  function chatTabElement(tab) {
    return S.page.querySelector(`.chat-tabs .nav-tab[data-tab="${tab}"]`);
  }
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
  function updateComposer() {
    const mode = composerMode();
    const visible = mode !== 'off' && S.session.tab === 'chat';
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
      toast('弹幕已发送');
    } catch (error) {
      toast(`发送失败：${error}`);
    } finally {
      S.session.sendingDanmaku = false;
      S.composer.classList.remove('is-sending');
      if (!S.session.destroyed) S.chatInput.focus();
    }
  }
  Object.assign(S, { placeholder, chatPlaceholderText, refreshChatPlaceholder, refreshRoomFollowStatus, renderChatFollow, openFollowList, showChatSkeleton, renderChatTab, renderChatSettings, setPlayerConfig, setConfig, setLocalSend, composerMode, chatGapToBottom, updateChatToBottom, scrollChatToBottom, chatDirection, neighbourChatTab, chatSlideApply, chatSlideRelease, chatSlideBegin, chatSlideMove, chatSlideSettle, applyChatTab, setChatTab, syncChatTabUnderline, updateComposer, submitDanmaku });
}

export function initChatTabs(S) {

  // ------------------------------------------------------------ 回到底部

  // 往上翻历史时新弹幕还在往下堆，底部会越来越远，给一个悬浮按钮直接跳回去。
  S.CHAT_PIN_GAP = 80; // 滚动后距底这么近就恢复跟随，新消息自动跟着滚
  S.CHAT_BUTTON_GAP = 160; // 拉开这么远才浮出按钮，免得轻微滚动就一直闪

  // ------------------------------------------------------------ 聊天栏翻页

  // 四个页签的固定顺序，决定横滑方向与相邻页。
  S.CHAT_TABS = ['chat', 'sc', 'follow', 'settings'];
  S.CHAT_SETTLE_MS = 220;
  S.chatSlide = null;

  // 标签下方的主色条：与顶栏共用一套测量，挂在聊天栏上。
  S.chatNav = createNavUnderline(S.page.querySelector('#chat-tabs'));

  // 发送框仅在「聊天」标签、且平台发送或本地弹幕开启时显示。

  // 发送纯文本弹幕，失败原因原样提示。

  // ------------------------------------------------------------ 竖屏画面尺寸

  /// 聊天区未折叠时预留 220px（矮屏按 35%）。
  S.MOBILE_CHAT_RESERVE = 220;

}
