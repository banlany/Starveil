// 直播间常量。
import { DANMAKU_PRESETS } from '../danmaku/config.js';
import { state } from '../data/store/index.js';
// 本场聊天全留在内存里，翻得到进房时的消息；DOM 只渲染其中一段（见聊天窗口）。

export const MAX_MESSAGES = 10000;
/// 聊天记录可选条数，设置页与默认值共用。
export const MESSAGE_LIMIT_OPTIONS = [20000, 10000, 5000, 1000];

/// 本次进房保留的聊天条数：读设置，非法值回落到默认。
export function messageLimit() {
  const raw = Math.round(Number(state.settings?.chat?.maxMessages));
  return MESSAGE_LIMIT_OPTIONS.includes(raw) ? raw : MAX_MESSAGES;
}
export const QUALITY_KEY = 'simple-live.quality.';
// 标题 / 人气 / 看过 / 大航海的刷新周期。
export const REFRESH_INFO_INTERVAL = 5 * 60 * 1000;

// 补悬挂 SC 时，剩余不足该时长的不补。
export const SC_BACKFILL_MIN_MS = 10_000;

// 浮动卡「时长均衡化」的最短停留时间。
export const SC_FLOAT_MIN_MS = 12_000;
// 均衡化按金额取停留时长，到这个金额就停到上限。
export const SC_PRICE_FULL = 500;
// 均衡化停留上限档位，默认 30 秒。
export const SC_FLOAT_MAX_CHOICES = [[15, '15 秒'], [20, '20 秒'], [30, '30 秒'], [60, '60 秒']];
export const SC_FLOAT_MAX_DEFAULT = 30;

// 直播间「设置」页签的数值项用下拉选择，档位与弹幕层共用 DANMAKU_PRESETS。
export const CS_PRESETS = DANMAKU_PRESETS;

/// 画面尺寸：与设置页「播放 → 画面尺寸」是同一份配置（player.scaleMode）。
export const SCALE_MODES = [
  ['contain', '适应'],
  ['cover', '铺满'],
  ['fill', '拉伸'],
];

/// 模式 → CSS object-fit。设置页与直播间共用这一份映射。
export function objectFitFor(mode) {
  return mode === 'cover' ? 'cover' : mode === 'fill' ? 'fill' : 'contain';
}

/// 数值项的选项表；当前值不在预设里时补一项，免得下拉框显示的不是实际值。
export function presetChoices(values, current, format = (value) => String(value)) {
  const list = [...values];
  const value = Number(current);
  if (Number.isFinite(value) && !list.includes(value)) {
    list.push(value);
    list.sort((a, b) => a - b);
  }
  return list.map((item) => ({ value: item, label: format(item), selected: item === value }));
}

/// 固定档位（粗细、性能档、帧率、过滤模式）的选项表。
export function fixedChoices(pairs, current) {
  return pairs.map(([value, label]) => ({ value, label, selected: String(value) === String(current) }));
}
