// 弹幕层共用的常量与档位表：设置页、直播间设置面板、渲染引擎都从这里取。

import { IS_MOBILE } from '../core/platform.js';

/// 行高倍数：字号乘以它就是槽高，显示区域与避让都按它计算。
export const LINE_HEIGHT_RATIO = 1.35;

/// 排队等待上限：引擎、主线程与 Worker 共用同一套默认值与下限。
export const QUEUE_WAIT_DEFAULT = 1200;
export const QUEUE_WAIT_MIN = 200;

/// 兜底默认值，与 store.js 的 DEFAULTS.danmaku 一致；fps 0 表示跟随屏幕。
export const FALLBACK_CONFIG = {
  font: 20,
  // 空串表示跟随界面字体（取 body 计算值）。
  fontFamily: '',
  weight: 700,
  opacity: 95,
  area: 40,
  lines: 10,
  speed: 'normal',
  stroke: true,
  strokeWidth: 2,
  fps: 0,
  perf: 'balanced',
  // 位图缓存条数；0 表示按性能档位取默认值。
  texCache: 0,
  emoji: true,
  bigEmojiLines: 2,
  // 重复弹幕合并：只保留一条并标 ×N；与 dedupe（直接丢弃）共用模式与窗口。
  merge: false,
  queueWait: QUEUE_WAIT_DEFAULT,
  // auto：依次尝试 DOM 合成、WebGPU、Canvas 2D。
  renderer: 'auto',
};

/// 渲染后端可选值。
export const RENDERER_OPTIONS = [
  { value: 'auto', label: '自动（默认）', desc: '依次尝试 DOM 合成、WebGPU、Canvas 2D' },
  { value: 'dom', label: 'DOM 合成', desc: '每条弹幕交给合成器做位移动画，显卡与内存开销最低' },
  { value: 'webgpu', label: 'WebGPU', desc: '每条弹幕作为纹理交给显卡合成；不可用时回退 Canvas 2D' },
  { value: '2d', label: 'Canvas 2D', desc: '兼容性最好' },
];

/// 位图缓存条数，0 表示按性能档位取默认。
export const TEX_CACHE_OPTIONS = [
  { value: 0, label: '按档位（默认）' },
  { value: 500, label: '500 条' },
  { value: 300, label: '300 条' },
];

/// 大表情可选行数（1 行 = 一个槽高），设置页与直播间共用。
export const BIG_EMOJI_LINE_OPTIONS = [1, 2, 3, 4, 5];

/// 滚动速度档位：CSS 像素/秒，与屏幕宽度无关。
/// 同一档位在任何设备上速度一致，屏幕越宽横穿越久（与 B 站行为一致）。
export const DANMAKU_SPEED_OPTIONS = [
  { value: 'slowest', label: '最慢', px: 60 },
  { value: 'slow', label: '慢', px: 110 },
  { value: 'normal', label: '适中', px: 160 },
  { value: 'fast', label: '快', px: 210 },
  { value: 'fastest', label: '最快', px: 260 },
];

/// 档位值 → 像素/秒。
export const SPEED_PX = Object.fromEntries(
  DANMAKU_SPEED_OPTIONS.map(({ value, px }) => [value, px]),
);

/// 旧版秒数、NaN、脏数据一律回落到默认档位。
export function normalizeSpeed(value) {
  return Object.prototype.hasOwnProperty.call(SPEED_PX, value) ? value : FALLBACK_CONFIG.speed;
}

/// 性能档位：只调整绘制成本，不改字号、颜色、区域。
/// dprCap 决定位图光栅化精度。canvasScale 不再降画布分辨率——实测把画布缩小再拉伸回屏幕
/// 会让字形明显发糊，观感损失远大于带宽收益；三档只保留 dprCap、描边与轨道间距的差异。
export const PERF_PROFILES = {
  balanced: { dprCap: IS_MOBILE ? 2 : 3, minSpace: 26, noStroke: false, canvasScale: 1 },
  smooth: { dprCap: 2, minSpace: 22, noStroke: false, canvasScale: 1 },
  ultra: { dprCap: 1.75, minSpace: 18, noStroke: true, canvasScale: 1 },
};

/// 各档位的位图缓存上限。
export const TEX_BUDGETS = {
  balanced: { entries: 600, bytes: 32 * 1024 * 1024 },
  smooth: { entries: 400, bytes: 20 * 1024 * 1024 },
  ultra: { entries: 240, bytes: 12 * 1024 * 1024 },
};

export const PERF_OPTIONS = [
  { value: 'balanced', label: '平衡（默认）', desc: '保留描边' },
  { value: 'smooth', label: '流畅', desc: '降低画布精度' },
  { value: 'ultra', label: '极速', desc: '再关描边，缩小间隔与位图缓存' },
];

export const FPS_OPTIONS = [
  { value: 0, label: '跟随屏幕', desc: '不限制重绘频率' },
  { value: 60, label: '60 帧', desc: '按屏幕刷新率间隔抽帧' },
];

/// 弹幕数值档位表，设置页与直播间「设置」页签共用。
export const DANMAKU_PRESETS = {
  opacity: [20, 30, 40, 50, 60, 70, 80, 90, 100],
  area: [15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100],
  lines: [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30],
  bigEmoji: BIG_EMOJI_LINE_OPTIONS,
  font: [12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 36, 40],
  strokeWidth: [0, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5],
  // 排队等待上限：超时未上屏的弹幕直接丢弃，避免迟到。
  queueWait: [600, 800, 1000, 1200, 1600, 2000, 3000],
  safe: [0, 4, 8, 12, 16, 20, 24, 30, 40, 50, 60],
  dedupeWindow: [1, 2, 3, 5, 8, 10, 15, 20, 30, 45, 60],
  dedupeStep: [1, 2, 3, 4, 5, 6, 8, 10],
};

/// 下拉行要的是 { 值: 文案 }，由选项表派生，设置页与直播间共用。
export const PERF_MAP = Object.fromEntries(PERF_OPTIONS.map((option) => [option.value, option.label]));
export const RENDERER_MAP = Object.fromEntries(RENDERER_OPTIONS.map((option) => [option.value, option.label]));
export const FPS_MAP = Object.fromEntries(FPS_OPTIONS.map((option) => [option.value, option.label]));
export const TEX_CACHE_MAP = Object.fromEntries(TEX_CACHE_OPTIONS.map((option) => [option.value, option.label]));

/// 把数值收进档位范围：设置可能来自旧版本或导入包，越界值一律夹住。
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
