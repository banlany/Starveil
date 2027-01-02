// 音量增强：把播放音量放大到 100%–200%。
// 高于 100% 时视频元素经同一个 WebAudio 增益节点输出，100% 时不建立音频链路。
// 设置只存本机；AudioContext 不可用或创建失败时保持 100%。
import { getSetting } from '../data/store/index.js';

const DEFAULT_PERCENT = 100;
const MIN_PERCENT = 100;
const MAX_PERCENT = 200;

const attached = new Set();
const nodes = new Map();
const resumeBound = new WeakSet();
let context = null;
let failed = false;

function contextCtor() {
  return window.AudioContext || window.webkitAudioContext || null;
}

function percentValue() {
  const raw = Number(getSetting('player.volumeBoost', DEFAULT_PERCENT));
  if (!Number.isFinite(raw)) return DEFAULT_PERCENT;
  return Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, Math.round(raw)));
}

function ensureContext() {
  if (context) return context;
  const Ctor = contextCtor();
  if (!Ctor) return null;
  try {
    context = new Ctor();
  } catch {
    failed = true;
    return null;
  }
  return context;
}

function resumeContext() {
  if (context?.state === 'suspended') context.resume().catch(() => {});
}

/// 当前增益系数：1 表示不增强；不支持时恒为 1。
export function volumeBoostGain() {
  if (failed || !contextCtor()) return 1;
  return percentValue() / 100;
}

/// 设置页说明：环境不支持或启用失败时提示保持 100%。
export function volumeBoostNote() {
  if (!contextCtor()) return '当前环境不支持 WebAudio，音量增强不可用，保持 100%';
  if (failed) return '音量增强未能启用，播放保持 100%';
  return '把播放音量放大到 100%–200%，只存本机；过高可能失真';
}

function applyTo(video) {
  const target = volumeBoostGain();
  let node = nodes.get(video);
  if (!node) {
    if (target <= 1) return;
    const ctx = ensureContext();
    if (!ctx) return;
    try {
      const source = ctx.createMediaElementSource(video);
      const gain = ctx.createGain();
      gain.gain.value = target;
      source.connect(gain);
      gain.connect(ctx.destination);
      node = { source, gain };
      nodes.set(video, node);
    } catch {
      failed = true;
      return;
    }
  } else {
    node.gain.gain.value = target;
  }
  resumeContext();
  if (!resumeBound.has(video)) {
    resumeBound.add(video);
    // 自动播放策略可能挂起音频上下文：播放开始时再恢复一次。
    video.addEventListener('play', resumeContext);
  }
}

/// 接入一个视频元素：当前增强高于 100% 时建立增益链路，否则保持直通。
export function attachVolumeBoost(video) {
  if (!video) return;
  attached.add(video);
  applyTo(video);
}

/// 视频元素移除前断开增益链路，避免模块持有旧节点。
export function detachVolumeBoost(video) {
  if (!video) return;
  const node = nodes.get(video);
  if (node) {
    try {
      node.source.disconnect();
      node.gain.disconnect();
    } catch {
      /* 节点已断开时忽略 */
    }
    nodes.delete(video);
  }
  attached.delete(video);
}

/// 设置改动后对已接入的视频立即生效。
export function applyVolumeBoost() {
  for (const video of attached) applyTo(video);
}
