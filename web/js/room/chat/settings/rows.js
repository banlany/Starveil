// 设置面板的行：行结构、下拉登记与各分组内容。
import { DANMAKU_SPEED_OPTIONS, FPS_OPTIONS, PERF_OPTIONS, RENDERER_MAP, TEX_CACHE_MAP } from '../../../danmaku/config.js';
import { icon } from '../../../ui/icons.js';
import { IS_MOBILE } from '../../../core/platform.js';
import { state } from '../../../data/store/index.js';
import { escapeHtml } from '../../../ui/components/index.js';
import { CS_PRESETS, MESSAGE_LIMIT_OPTIONS, SC_FLOAT_MAX_CHOICES, SC_FLOAT_MAX_DEFAULT, fixedChoices, presetChoices } from '../../config.js';

/// 面板与设置页共用同一套行结构：标题与说明在左，控件靠右。
export function settingRowHtml({ id = '', title, desc = '', control = '', clickable = false }) {
  return `
      <div class="setting-row${clickable ? ' clickable' : ''}"${id ? ` id="${id}"` : ''}>
        <div class="setting-info">
          <div class="setting-title">${title}</div>
          ${desc ? `<div class="setting-desc">${desc}</div>` : ''}
        </div>
        <div class="setting-control">${control}</div>
      </div>`;
}

export function settingGroupHtml(label, rows) {
  return `<div class="settings-group-label">${label}</div><div class="settings-group">${rows.join('')}</div>`;
}

/// 数值项使用自绘下拉（按钮 + openMenu），选项表在这里登记，绑定由调用方完成。
export function settingPickerHtml(pickers, id, key, choices, numeric = true, scope = 'danmaku') {
  pickers.push({ id, key, choices, numeric, scope });
  const current = choices.find((item) => item.selected) || choices[0];
  return `<button type="button" class="select-btn small chat-setting-select" id="${id}" data-value="${escapeHtml(String(current.value))}" aria-haspopup="menu"><span class="chat-setting-value">${escapeHtml(current.label)}</span>${icon('chevronDown', 13)}</button>`;
}

export function danmakuDisplayGroupHtml(S, config, pickers) {
  return settingGroupHtml('弹幕显示', [
    settingRowHtml({ title: '弹幕开关', desc: '关闭后不显示滚动弹幕', control: `<button class="switch" id="cs-enabled" aria-checked="${S.session.danmakuEnabled}"></button>` }),
    settingRowHtml({ title: '显示区域', control: settingPickerHtml(pickers, 'cs-area', 'area', presetChoices(CS_PRESETS.area, config.area, (value) => `${value}%`)) }),
    settingRowHtml({ title: '显示几行', control: settingPickerHtml(pickers, 'cs-lines', 'lines', presetChoices(CS_PRESETS.lines, config.lines, (value) => `${value} 行`)) }),
    settingRowHtml({ title: '显示弹幕表情', desc: '关闭后显示表情代码', control: `<button class="switch" id="cs-emoji" aria-checked="${config.emoji !== false}"></button>` }),
    settingRowHtml({ title: '大表情大小', control: settingPickerHtml(pickers, 'cs-big-emoji', 'bigEmojiLines', presetChoices(CS_PRESETS.bigEmoji, config.bigEmojiLines, (value) => `${value} 行`)) }),
    settingRowHtml({ title: '滚动速度', control: settingPickerHtml(pickers, 'cs-speed', 'speed', fixedChoices(DANMAKU_SPEED_OPTIONS.map(({ value, label }) => [value, label]), config.speed), false) }),
    settingRowHtml({ title: '不透明度', control: settingPickerHtml(pickers, 'cs-opacity', 'opacity', presetChoices(CS_PRESETS.opacity, config.opacity, (value) => `${value}%`)) }),
    settingRowHtml({ title: '字体大小', control: settingPickerHtml(pickers, 'cs-font', 'font', presetChoices(CS_PRESETS.font, config.font, (value) => `${value} px`)) }),
    ...(IS_MOBILE ? [] : [settingRowHtml({ title: '字体', control: `<button type="button" class="select-btn small chat-setting-select" id="cs-font-family" aria-haspopup="dialog"><span class="chat-setting-value"${config.fontFamily ? ` style="font-family:'${escapeHtml(config.fontFamily)}'"` : ''}>${escapeHtml(config.fontFamily || '跟随界面')}</span>${icon('chevronDown', 13)}</button>` })]),
    settingRowHtml({ title: '字体粗细', control: settingPickerHtml(pickers, 'cs-weight', 'weight', fixedChoices([[300, '极细'], [400, '很细'], [500, '正常'], [600, '小粗'], [700, '偏粗'], [800, '很粗'], [900, '极粗']], config.weight)) }),
    settingRowHtml({ title: '弹幕描边', control: `<button class="switch" id="cs-stroke" aria-checked="${config.stroke}"></button>` }),
    settingRowHtml({ title: '描边宽度', control: settingPickerHtml(pickers, 'cs-stroke-width', 'strokeWidth', presetChoices(CS_PRESETS.strokeWidth, config.strokeWidth, (value) => `${value} px`)) }),
    settingRowHtml({ title: '帧率上限', control: settingPickerHtml(pickers, 'cs-fps', 'fps', fixedChoices(FPS_OPTIONS.map((option) => [option.value, option.label]), config.fps)) }),
    settingRowHtml({ title: '顶部安全边距', control: settingPickerHtml(pickers, 'cs-safe-top', 'safeTop', presetChoices(CS_PRESETS.safe, config.safeTop, (value) => `${value} px`)) }),
    settingRowHtml({ title: '底部安全边距', control: settingPickerHtml(pickers, 'cs-safe-bottom', 'safeBottom', presetChoices(CS_PRESETS.safe, config.safeBottom, (value) => `${value} px`)) }),
  ]);
}

export function performanceGroupHtml(config, pickers) {
  return settingGroupHtml('性能', [
    settingRowHtml({ title: '性能档位', control: settingPickerHtml(pickers, 'cs-perf', 'perf', fixedChoices(PERF_OPTIONS.map((option) => [option.value, option.label]), config.perf), false) }),
    settingRowHtml({ title: '排队等待上限', control: settingPickerHtml(pickers, 'cs-queue-wait', 'queueWait', presetChoices(CS_PRESETS.queueWait, config.queueWait, (value) => `${(value / 1000).toFixed(1)} 秒`)) }),
    settingRowHtml({ title: '渲染后端', control: settingPickerHtml(pickers, 'cs-renderer', 'renderer', fixedChoices(Object.entries(RENDERER_MAP), config.renderer), false) }),
    settingRowHtml({ title: '位图缓存', control: settingPickerHtml(pickers, 'cs-tex-cache', 'texCache', fixedChoices(Object.entries(TEX_CACHE_MAP), config.texCache)) }),
  ]);
}

export function sendGroupHtml(config) {
  return settingGroupHtml('发送弹幕', [
    settingRowHtml({ title: '本地弹幕', desc: '只在本机显示，不发送到平台', control: `<button class="switch" id="cs-local" aria-checked="${config.localSend === true}"></button>` }),
  ]);
}

export function blockGroupHtml(config) {
  return settingGroupHtml('弹幕屏蔽', [
    settingRowHtml({ title: '启用弹幕屏蔽', desc: '关闭后关键词屏蔽不生效', control: `<button class="switch" id="cs-block" aria-checked="${config.block}"></button>` }),
    settingRowHtml({
      id: 'cs-block-keywords-row',
      title: '关键词屏蔽',
      desc: '内容包含任一词语就不显示',
      clickable: true,
      control: `<span class="value-text" id="cs-block-keywords-value"></span><span class="chev">${icon('chevron', 17)}</span>`,
    }),
  ]);
}

export function repeatGroupHtml(config, pickers) {
  return settingGroupHtml('重复弹幕', [
    settingRowHtml({
      id: 'cs-merge-row',
      title: '重复弹幕合并',
      desc: '同一条只留一条并标 ×N；与重复过滤互斥',
      control: `<button class="switch" id="cs-merge" aria-checked="${config.merge}"></button>`,
    }),
    settingRowHtml({
      id: 'cs-dedupe-row',
      title: '重复过滤',
      desc: '窗口内重复到第 N 条起丢弃；与重复合并互斥',
      control: `<button class="switch" id="cs-dedupe" aria-checked="${config.dedupe}"></button>`,
    }),
    settingRowHtml({ id: 'cs-dedupe-mode-row', title: '判定模式', desc: '按内容只比正文，按用户只比昵称', control: settingPickerHtml(pickers, 'cs-dedupe-mode', 'dedupeMode', fixedChoices([['content', '按内容'], ['user', '按用户']], config.dedupeMode), false) }),
    settingRowHtml({ id: 'cs-dedupe-window-row', title: '判定窗口', desc: '重复判定的时间范围', control: settingPickerHtml(pickers, 'cs-dedupe-window', 'dedupeWindow', presetChoices(CS_PRESETS.dedupeWindow, config.dedupeWindow, (value) => `${value} 秒`)) }),
    settingRowHtml({ id: 'cs-dedupe-step-row', title: '过滤步长', desc: '窗口内重复到第几条开始丢', control: settingPickerHtml(pickers, 'cs-dedupe-step', 'dedupeStep', presetChoices(CS_PRESETS.dedupeStep, config.dedupeStep, (value) => `${value} 条`)) }),
  ]);
}

export function chatHistoryGroupHtml(pickers) {
  return settingGroupHtml('聊天区', [
    settingRowHtml({
      title: '在聊天区显示 SC 与礼物',
      desc: '控制 SC、大礼物与舰长 / 钻粉播报是否显示在聊天区',
      control: `<button class="switch" id="cs-show-sc" aria-checked="${state.settings.chat?.showScInChat !== false}"></button>`,
    }),
    settingRowHtml({
      title: '聊天记录上限',
      desc: '本次进房保留的消息条数',
      control: settingPickerHtml(pickers, 'cs-max-messages', 'maxMessages', fixedChoices(MESSAGE_LIMIT_OPTIONS.map((value) => [value, value >= 10000 ? `${value / 10000} 万条` : `${value} 条`]), state.settings.chat?.maxMessages), true, 'chat'),
    }),
  ]);
}

export function superChatGroupHtml(pickers) {
  return settingGroupHtml('SC 设置', [
    settingRowHtml({ title: '到期自动消失', control: `<button class="switch" id="cs-sc-auto" aria-checked="${state.settings.player.superChatAutoRemove}"></button>` }),
    settingRowHtml({ title: 'SC 浮动显示', desc: '横屏浮在画面左下角，竖屏浮在聊天区顶部', control: `<button class="switch" id="cs-sc-float" aria-checked="${state.settings.player.superChatOverlay}"></button>` }),
    settingRowHtml({ title: '浮动卡默认折叠', desc: '横屏浮动卡的初始状态', control: `<button class="switch" id="cs-sc-fold" aria-checked="${state.settings.player.superChatFold !== false}"></button>` }),
    settingRowHtml({ title: '浮动时长均衡', desc: '按金额独立计时（12 秒至上限）', control: `<button class="switch" id="cs-sc-balance" aria-checked="${state.settings.player.superChatBalance !== false}"></button>` }),
    settingRowHtml({ title: '最长停留', desc: '金额最高时的停留上限', control: settingPickerHtml(pickers, 'cs-sc-max', 'superChatMax', fixedChoices(SC_FLOAT_MAX_CHOICES, state.settings.player.superChatMax || SC_FLOAT_MAX_DEFAULT), true, 'player') }),
    settingRowHtml({ title: '将舰长 / 钻粉消息视为 SC', desc: '舰长 / 钻粉播报同时进入 SC 页签与浮层', control: `<button class="switch" id="cs-sc-guard" aria-checked="${state.settings.player.superChatGuardAsSc === true}"></button>` }),
    settingRowHtml({ title: '将礼物视为 SC', desc: '飞机、火箭等大礼物按 SC 显示；关闭后只作为普通消息', control: `<button class="switch" id="cs-sc-gift" aria-checked="${state.settings.player.superChatGiftAsSc !== false}"></button>` }),
  ]);
}
