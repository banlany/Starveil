// 重复合并与重复过滤互斥：开一个就把另一个关掉。
// 判定模式、判定窗口、过滤步长只对过滤生效；合并固定按内容生成合并键。
import { saveSettings, state } from '../data/store/index.js';

/// 互斥的一对开关，键名可带或不带 `danmaku.` 前缀。
export const REPEAT_KEYS = new Set(['danmaku.merge', 'danmaku.dedupe']);

export function applyRepeatSwitch(key, value) {
  const short = key.startsWith('danmaku.') ? key.slice(8) : key;
  if (short !== 'merge' && short !== 'dedupe') return null;
  const config = state.settings.danmaku;
  config[short] = Boolean(value);
  if (config[short]) config[short === 'merge' ? 'dedupe' : 'merge'] = false;
  saveSettings();
  return config;
}
