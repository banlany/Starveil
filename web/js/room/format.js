// 直播间纯函数：选项表与平台角标。
import { platformIconHtml } from '../ui/icons.js';
/// 数值项的选项表；当前值不在预设里时补一项。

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
export function platformBadgeHtml(platform) {
  return `<span class="platform-badge">${platformIconHtml(platform, 15)}</span>`;
}
