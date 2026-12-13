// 聊天区的弹幕设置面板，与设置页共用一行结构。
import { DANMAKU_SPEED_OPTIONS, FPS_OPTIONS, PERF_OPTIONS, RENDERER_MAP, TEX_CACHE_MAP } from '../../danmaku/config.js';
import { icon } from '../../ui/icons.js';
import { IS_MOBILE } from '../../core/platform.js';
import { fontLabelOf, openFontPicker } from '../../ui/font-picker.js';
import { saveSettings, state } from '../../data/store/index.js';
import { confirmDialog, escapeHtml, openMenu } from '../../ui/components/index.js';
import { fixedChoices, presetChoices } from '../format.js';
import { blockKeywordsOf, openBlockKeywordsDialog } from '../../ui/block-keywords.js';
import { applyRepeatSwitch } from '../../danmaku/repeat.js';
import { CS_PRESETS, MESSAGE_LIMIT_OPTIONS, SC_FLOAT_MAX_CHOICES, SC_FLOAT_MAX_DEFAULT } from '../config.js';

export function registerChatPanel(S) {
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
      S.setLocalSend(next);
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
    if (key === 'emoji' && S.session.tab === 'chat') S.renderChatTab();
    // 大表情档位改动需单独推一次聊天栏的 CSS 变量。
    if (key === 'bigEmojiLines') S.applyBigEmojiSize(value);

    // 其余参数交给弹幕层；仅字号变化需要重建实例。
    S.danmaku?.update(state.settings.danmaku);
    // 边距变化会改变容器尺寸，弹幕层自己会感知并重排。
    if (['opacity', 'lines', 'area', 'font', 'fontFamily', 'weight', 'stroke', 'strokeWidth', 'safeTop', 'safeBottom'].includes(key)) {
      S.applyDanmakuStyle();
    }
  }

  Object.assign(S, { renderChatSettings, setPlayerConfig, setConfig });
}
