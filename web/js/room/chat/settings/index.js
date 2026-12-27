// 设置面板：开关、下拉与分组的绑定，行内容在 rows.js。
import { state, saveSettings } from '../../../data/store/index.js';
import { fontLabelOf, openFontPicker } from '../../../ui/font-picker.js';
import { confirmDialog, openMenu } from '../../../ui/components/index.js';
import { blockKeywordsOf, openBlockKeywordsDialog } from '../../../ui/block-keywords.js';
import { applyRepeatSwitch } from '../../../danmaku/repeat.js';
import {
  blockGroupHtml,
  chatHistoryGroupHtml,
  danmakuDisplayGroupHtml,
  performanceGroupHtml,
  repeatGroupHtml,
  sendGroupHtml,
  superChatGroupHtml,
} from './rows.js';

export function registerChatPanel(S) {
  function renderChatSettings(target = S.chatPane) {
    const config = state.settings.danmaku;
    const wrap = document.createElement('div');
    wrap.className = 'chat-settings';

    /// 数值项使用自绘下拉（按钮 + openMenu），选项表在渲染时登记。
    const pickers = [];
    wrap.innerHTML = [
      danmakuDisplayGroupHtml(S, config, pickers),
      performanceGroupHtml(config, pickers),
      sendGroupHtml(config),
      blockGroupHtml(config),
      repeatGroupHtml(config, pickers),
      chatHistoryGroupHtml(pickers),
      superChatGroupHtml(pickers),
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
    const scSwitch = wrap.querySelector('#cs-show-sc');
    scSwitch.addEventListener('click', () => {
      const value = scSwitch.getAttribute('aria-checked') !== 'true';
      scSwitch.setAttribute('aria-checked', String(value));
      setChatConfig('showScInChat', value);
    });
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
    bindPlayerSwitch('cs-sc-guard', 'superChatGuardAsSc');
    bindPlayerSwitch('cs-sc-gift', 'superChatGiftAsSc');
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
    if (key === 'superChatGuardAsSc' || key === 'superChatGiftAsSc') S.syncScSourceFilters();
  }
  function setChatConfig(key, value) {
    state.settings.chat[key] = value;
    saveSettings();
    if (key === 'showScInChat') S.pruneChatBroadcastLines();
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
