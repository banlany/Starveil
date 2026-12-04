// 弹幕层共用的常量与档位表：设置页、直播间设置面板、渲染引擎都从这里取。

import { IS_MOBILE } from '../platform.js';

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
  speed: 8,
  stroke: true,
  strokeWidth: 2,
  fps: 0,
  perf: 'balanced',
  emoji: true,
  bigEmojiLines: 2,
  queueWait: QUEUE_WAIT_DEFAULT,
  // auto：能用 WebGPU 就用，否则退回 Canvas 2D。
  renderer: 'auto',
};

/// 渲染后端可选值。
export const RENDERER_OPTIONS = [
  { value: 'auto', label: '自动（默认）', desc: '支持 WebGPU 时用 GPU 合成' },
  { value: '2d', label: 'Canvas 2D', desc: '兼容性最好' },
  { value: 'webgpu', label: 'WebGPU', desc: 'GPU 合成；不可用时自动回退' },
];

/// 大表情可选行数（1 行 = 一个槽高），设置页与直播间共用。
export const BIG_EMOJI_LINE_OPTIONS = [1, 2, 3, 4, 5];

/// 性能档位：只调整绘制成本，不改字号、颜色、区域。
/// dprCap 管位图光栅化精度（字形锐利度），canvasScale 管画布/合成层分辨率。
/// 两者拆开：位图保持锐利，只把「把一堆位图贴上去」的那张画布降分辨率，
/// 大字屏上显存带宽按 canvasScale² 下降，而字形仍按 dprCap 光栅化。
export const PERF_PROFILES = {
  balanced: { dprCap: IS_MOBILE ? 2 : 3, minSpace: 26, noStroke: false, canvasScale: 1 },
  smooth: { dprCap: 1.75, minSpace: 22, noStroke: false, canvasScale: 0.75 },
  ultra: { dprCap: 1.25, minSpace: 18, noStroke: true, canvasScale: 0.5 },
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
  speed: [3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20],
  strokeWidth: [0, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5],
  // 排队等待上限：超时未上屏的弹幕直接丢弃，避免迟到。
  queueWait: [600, 800, 1000, 1200, 1600, 2000, 3000],
  safe: [0, 4, 8, 12, 16, 20, 24, 30, 40, 50, 60],
  dedupeWindow: [1, 2, 3, 5, 8, 10, 15, 20, 30, 45, 60],
  dedupeStep: [1, 2, 3, 4, 5, 6, 8, 10],
};
