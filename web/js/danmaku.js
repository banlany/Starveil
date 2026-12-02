// 弹幕层入口：调度、位图缓存与渲染都在 danmaku/ 下。
// 这里只统一导出对外接口与设置页共用的档位表。

export { createDanmakuLayer } from './danmaku/index.js';
export { DANMAKU_PRESETS, FPS_OPTIONS, PERF_OPTIONS, RENDERER_OPTIONS } from './danmaku/config.js';
