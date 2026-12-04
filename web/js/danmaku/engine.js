// 弹幕引擎核心：设置、成条、调度、位图与渲染，不碰 DOM。
// 主线程（回退）与 Worker（默认）共用同一份实现。
// 时钟由外部驱动：主线程每帧发一次 tick，位置全部按时间戳计算。

import {
  FALLBACK_CONFIG,
  BIG_EMOJI_LINE_OPTIONS,
  LINE_HEIGHT_RATIO,
  PERF_PROFILES,
  QUEUE_WAIT_DEFAULT,
  QUEUE_WAIT_MIN,
  SPEED_PX,
  normalizeSpeed,
} from './config.js';
import { lineHeightFor } from './scheduler.js';
import { plainEmoticonText } from './emoticon-text.js';

/// 默认字体族：取不到界面字体时使用。
export const FALLBACK_FONT =
  '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif';

/// 弹幕画布的设备像素上限。4K 屏按 dpr 2 建画布是 830 万像素，
/// 与视频一起每帧合成时占满显存带宽；超过上限就降 dpr，最低 1。
const MAX_CANVAS_PIXELS = 2_400_000;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * 创建引擎。
 * @param {object} options
 * @param {object} options.backend 渲染后端（2d / webgpu）
 * @param {object} options.tex 位图缓存
 * @param {object} options.scheduler 轨道调度
 * @param {object} options.config 初始设置
 * @param {string} options.bodyFont 界面字体，作为设置字体不存在时的回退
 * @param {(images: number) => void} [options.onImageNeeded] 需要主线程加载的表情地址
 */
export function createEngine({ backend, tex, scheduler, config = null, bodyFont = '', onImageNeeded = null }) {
  let settings = { ...FALLBACK_CONFIG, ...(config || {}) };
  settings.speed = normalizeSpeed(settings.speed);
  let bodyFamily = bodyFont || FALLBACK_FONT;
  let enabled = true;
  let destroyed = false;
  let seq = 0;
  let familyCache = null;
  let hovered = null;
  // 最近一帧的时间戳，入队时间与调度共用一个时钟。
  let clock = 0;
  let width = 1;
  let height = 1;
  let pixelRatio = 1;
  // 位图光栅化 dpr 与画布合成 dpr 分开记：前者决定字形锐利度，后者决定显存带宽。
  let texDpr = 1;
  let canvasDpr = 1;
  // 上一帧的渲染耗时，弹幕性能面板读取。
  let lastTickMs = 0;
  // 真正画出弹幕的帧率（区别于 rAF 频率）与上屏延迟，按渲染线程的帧时钟统计。
  let drawFrames = 0;
  let drawFps = 0;
  let fpsWindow = 0;
  // 逐帧位移抖动：跟踪屏上一条滚动弹幕，记录最近若干帧的实际位移。
  // 匀速时每帧位移恒定，抖动率接近 0；值越大说明运动越一顿一顿。
  let trackedId = 0;
  let trackedX = 0;
  let trackedAt = 0;
  const motionDeltas = [];
  const MOTION_SAMPLES = 60;
  // canvas 提交节拍：渲染线程两次「真正提交绘制」之间的墙钟间隔。
  // 这是 JS 侧最接近「一帧画到画布、交给合成器」的节拍，比 rAF 回调更贴近上屏体感。
  let lastSubmitAt = 0;
  const submitGaps = [];
  const SUBMIT_SAMPLES = 60;

  /// 表情位图：由主线程加载后转交，未就绪的弹幕不上屏。
  /// 位图所有权在引擎里，淘汰、覆盖与销毁都要 close。
  const images = new Map();

  /// 淘汰最久未用的位图。待上屏条目仍引用的地址保留，避免生成位图时取到空图。
  function evictImages(keepUrl) {
    if (images.size <= 300) return;
    const used = new Set();
    for (const item of scheduler.pending) {
      for (const url of item.images) used.add(url);
    }
    for (const [url, entry] of images) {
      if (images.size <= 300) break;
      if (url === keepUrl || used.has(url)) continue;
      entry.bitmap?.close?.();
      images.delete(url);
    }
  }

  function profile() {
    return PERF_PROFILES[settings.perf] || PERF_PROFILES.balanced;
  }

  function fontFamilyFor() {
    if (familyCache) return familyCache;
    const family = String(settings.fontFamily || '').trim();
    familyCache = family ? `"${family}", ${bodyFamily}` : bodyFamily;
    return familyCache;
  }

  function strokeWidthFor() {
    if (profile().noStroke) return 0;
    if (!settings.stroke) return 0;
    return Math.max(0, Number(settings.strokeWidth) || 0);
  }

  function currentSlotH() {
    return lineHeightFor(clamp(Number(settings.font) || FALLBACK_CONFIG.font, 12, 48));
  }

  /// 大表情占几行，按当前可用槽数收窄。
  function bigEmojiLines(slotH) {
    const raw = Math.round(Number(settings.bigEmojiLines) || 2);
    const lines = clamp(raw, 1, BIG_EMOJI_LINE_OPTIONS.length);
    const capacity = Math.max(1, Math.floor(scheduler.state.regionH / slotH) || 1);
    return Math.min(lines, capacity);
  }

  /// 表情尺寸：大表情高 = 行数 × 槽高；小表情缩到一个槽高内。
  function fitEmoticon(w, h, fontSize, lines, slotH) {
    const rawWidth = Math.max(1, Number(w) || 20);
    const rawHeight = Math.max(1, Number(h) || 20);
    const big = lines > 0;
    const nextHeight = big ? slotH * lines : Math.max(12, Math.round(fontSize * LINE_HEIGHT_RATIO * 0.92));
    const nextWidth = (rawWidth / rawHeight) * nextHeight;
    // 横条表情限宽：大表情 10 字宽、小表情 8 字宽，超出时等比缩小。
    const maxWidth = fontSize * (big ? 10 : 8);
    if (nextWidth > maxWidth) {
      const scale = maxWidth / nextWidth;
      return { w: Math.max(1, Math.round(maxWidth)), h: Math.max(1, Math.round(nextHeight * scale)) };
    }
    return { w: Math.max(1, Math.round(nextWidth)), h: Math.max(1, Math.round(nextHeight)) };
  }

  /// 把正文切成文本段与表情段；关闭表情时按带中括号的表情代码显示。
  function buildSegs(message, fontSize, slotH) {
    const text = message.text == null ? '' : String(message.text);
    const list = Array.isArray(message.emoticons) ? message.emoticons : [];
    if (!text) return [];
    if (settings.emoji === false) return [{ type: 'text', text: plainEmoticonText(message) }];
    if (!list.length) return [{ type: 'text', text }];

    const whole = text.trim();
    const hits = [];
    for (const emoticon of list) {
      const key = typeof emoticon?.key === 'string' ? emoticon.key : '';
      const url = typeof emoticon?.url === 'string' ? emoticon.url : '';
      if (!key || !url) continue;
      let from = 0;
      for (;;) {
        const at = text.indexOf(key, from);
        if (at < 0) break;
        // 仅当正文只有该表情时才按大表情处理。
        hits.push({ at, key, url, emoticon, big: Boolean(emoticon.big) && whole === key.trim() });
        from = at + key.length;
      }
    }
    if (!hits.length) return [{ type: 'text', text }];
    hits.sort((a, b) => a.at - b.at);

    const segs = [];
    let cursor = 0;
    for (const hit of hits) {
      if (hit.at < cursor) continue;
      if (hit.at > cursor) segs.push({ type: 'text', text: text.slice(cursor, hit.at) });
      const size = fitEmoticon(
        hit.emoticon.width,
        hit.emoticon.height,
        fontSize,
        hit.big ? bigEmojiLines(slotH) : 0,
        slotH,
      );
      segs.push({ type: 'image', url: hit.url, w: size.w, h: size.h });
      if (onImageNeeded) onImageNeeded(hit.url);
      // 图由主线程异步加载：先登记占位，`prepare` 才会等图到位再光栅化。
      // 没有占位时 `prepare` 查不到这个 url，位图会当场按「无图」生成并被缓存，表情永久缺失。
      if (!images.has(hit.url)) images.set(hit.url, { bitmap: null, ready: false, failed: false });
      cursor = hit.at + hit.key.length;
    }
    if (cursor < text.length) segs.push({ type: 'text', text: text.slice(cursor) });
    return segs.filter((seg) => seg.type === 'image' || seg.text);
  }

  /// 生成一条待上屏的弹幕：样式与尺寸在入队时固定，之后只读。
  function createItem(message) {
    const fontSize = clamp(Number(settings.font) || FALLBACK_CONFIG.font, 12, 48);
    const slotH = lineHeightFor(fontSize);
    const color =
      message.color == null
        ? '#ffffff'
        : `#${(Number(message.color) & 0xffffff).toString(16).padStart(6, '0')}`;
    const position = Number(message.position) || 0;
    const kind = position === 1 ? 'top' : position === 2 ? 'bottom' : 'scroll';
    const segs = buildSegs(message, fontSize, slotH);
    if (!segs.length) return null;
    const style = {
      fontSize,
      fontFamily: fontFamilyFor(),
      weight: String(settings.weight || FALLBACK_CONFIG.weight),
      color,
      strokeWidth: strokeWidthFor(),
      slotH,
    };
    const size = tex.measure(segs, style);
    return {
      id: ++seq,
      kind,
      segs,
      style,
      size,
      w: size.w,
      h: size.h,
      // 以下字段在分配轨道时写入。
      W: 0,
      v: 0,
      top: 0,
      born: 0,
      exitAt: 0,
      frozenAt: 0,
      tex: null,
      images: segs.filter((seg) => seg.type === 'image').map((seg) => seg.url),
    };
  }

  /// 位图就绪才能上屏；表情图未加载或本帧光栅化预算用完时留到下一帧。
  function prepare(item) {
    if (item.tex) return true;
    for (const url of item.images) {
      const entry = images.get(url);
      if (entry && !entry.ready && !entry.failed) return false;
    }
    const entry = tex.build(item.segs, item.style, item.size, (url) => images.get(url)?.bitmap || null);
    if (!entry || !entry.bitmapDone) return false;
    item.tex = entry;
    backend.upload?.(entry);
    return true;
  }

  function applyConfig() {
    const slotH = currentSlotH();
    const area = clamp(Number(settings.area) || 40, 10, 100);
    const lines = Math.max(1, Number(settings.lines) || 10);
    const regionH = Math.min((height * area) / 100, Math.max(slotH, lines * slotH));
    const perf = profile();
    // 位图按档位 dprCap 光栅化，保持字形锐利；画布再乘 canvasScale 降低合成分辨率。
    // 两者拆开后，降档只缩小「贴位图的那张画布」，不重新光栅化字形。
    const wanted = Math.min(pixelRatio, perf.dprCap);
    const fit = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, width * height));
    texDpr = Math.max(1, Math.min(wanted, fit));
    canvasDpr = Math.max(0.5, Math.min(3, texDpr * perf.canvasScale));
    tex.setPerf?.(settings.perf);
    tex.setDpr(texDpr);
    backend.resize(width, height, canvasDpr);
    backend.setSourceScale?.(canvasDpr / texDpr);
    scheduler.configure({
      width,
      height,
      slotH,
      regionH,
      minSpace: perf.minSpace,
      baseSpeed: SPEED_PX[settings.speed] || SPEED_PX.normal,
      maxWait: clamp(Number(settings.queueWait) || QUEUE_WAIT_DEFAULT, QUEUE_WAIT_MIN, 10000),
    });
  }

  /// 字体栈变化后重做位图。屏上弹幕保留自己的位图直到离场。
  function resetTextCache() {
    familyCache = null;
    tex.clear();
    backend.clearCache?.();
  }

  /// 平均绝对偏差 / 平均值 × 100：反映持续的不规则程度，单个离群样本只占 1/样本数。
  /// 用于逐帧位移（匀速时应接近 0，卡一下不算抖动）。
  function jitterOf(values, minSamples = 10) {
    if (values.length < minSamples) return null;
    let sum = 0;
    for (const d of values) sum += d;
    const mean = sum / values.length;
    if (mean <= 0) return 0;
    let dev = 0;
    for (const d of values) dev += Math.abs(d - mean);
    return Math.round((dev / values.length / mean) * 1000) / 10;
  }

  /// 最大偏差 / 平均值 × 100：出帧断档会立刻顶上去，用于提交节拍的卡顿告警。
  function peakJitterOf(values) {
    if (values.length < 10) return null;
    let sum = 0;
    for (const d of values) sum += d;
    const mean = sum / values.length;
    if (mean <= 0) return 0;
    let maxDev = 0;
    for (const d of values) {
      const dev = Math.abs(d - mean);
      if (dev > maxDev) maxDev = dev;
    }
    return Math.round((maxDev / mean) * 1000) / 10;
  }

  const api = {
    /** 画布尺寸与像素比变化时重算轨道。 */
    resize(nextWidth, nextHeight, dpr) {
      width = Math.max(1, nextWidth);
      height = Math.max(1, nextHeight);
      pixelRatio = Math.min(3, Math.max(1, Number(dpr) || 1));
      applyConfig();
      if (clock > 0) scheduler.rescaleWidth(clock);
    },
    /** 应用新的弹幕设置；已上屏的弹幕保持原有快照。 */
    update(next) {
      const previous = settings;
      const nextBody = String(next?.bodyFont || bodyFamily);
      const fontChanged = nextBody !== bodyFamily;
      settings = { ...FALLBACK_CONFIG, ...(next || {}) };
      settings.speed = normalizeSpeed(settings.speed);
      bodyFamily = nextBody;
      if (fontChanged || previous.fontFamily !== settings.fontFamily) resetTextCache();
      applyConfig();
    },
    /** 立刻交给调度；放不下时排队，超过等待上限才丢弃。 */
    send(message) {
      if (destroyed || !enabled) return;
      const item = createItem(message);
      if (item) scheduler.push(item, clock);
    },
    /** 表情图就绪。 */
    setImage(url, bitmap) {
      const known = images.get(url);
      if (known) {
        known.bitmap?.close?.();
        known.bitmap = bitmap;
        known.ready = true;
        known.failed = false;
      } else {
        images.set(url, { bitmap, ready: true, failed: false });
      }
      evictImages(url);
    },
    failImage(url) {
      const known = images.get(url);
      if (known) known.failed = true;
      else {
        images.set(url, { bitmap: null, ready: false, failed: true });
        evictImages(url);
      }
    },
    /** 一帧：光栅化预算、调度、绘制。返回屏上与队列是否全空。 */
    tick(now, frameMs = 0) {
      if (destroyed || !enabled) return true;
      const started = performance.now();
      clock = now;
      // 真实 rAF 间隔交给光栅化预算，平滑后的时钟只用于位置与调度。
      tex.tick(frameMs);
      scheduler.step(now, prepare);
      backend.render(
        scheduler.items,
        scheduler.fixed,
        now,
        clamp((Number(settings.opacity) || 95) / 100, 0.1, 1),
      );
      if (backend.state?.count > 0) {
        drawFrames += 1;
        // 只记真正画出弹幕的帧：空屏帧没提交绘制，不该算进 canvas 提交节拍。
        if (lastSubmitAt > 0) {
          const gap = started - lastSubmitAt;
          if (gap > 0 && gap < 500) {
            submitGaps.push(gap);
            if (submitGaps.length > SUBMIT_SAMPLES) submitGaps.shift();
          }
        }
        lastSubmitAt = started;
      }
      // 出帧率按墙钟统计：平滑时钟在欠账追赶时会拉长窗口，导致读数偏低。
      const wallNow = performance.now();
      if (!fpsWindow) fpsWindow = wallNow;
      if (wallNow - fpsWindow >= 1000) {
        drawFps = Math.round((drawFrames * 1000) / (wallNow - fpsWindow));
        drawFrames = 0;
        fpsWindow = wallNow;
      }
      // 跟踪一条滚动弹幕的逐帧速度（px/ms）。匀速时每帧速度相同，抖动率接近 0；
      // 按速度而非位移采样，换弹幕后不同弹幕的速度差不会算成抖动。
      const probe = scheduler.items[0];
      if (probe && probe.kind === 'scroll') {
        const t = probe.frozenAt || now;
        const x = probe.W - (probe.v * (t - probe.born)) / 1000;
        if (probe.id === trackedId && trackedAt > 0) {
          const gap = now - trackedAt;
          if (gap > 0 && gap < 100) {
            motionDeltas.push(Math.abs(x - trackedX) / gap);
            if (motionDeltas.length > MOTION_SAMPLES) motionDeltas.shift();
          }
        } else {
          // 换跟踪目标只丢这一帧的速度，窗口不清空：频繁清空会让读数被单帧离群值带跑。
          trackedId = probe.id;
        }
        trackedX = x;
        trackedAt = now;
      } else {
        trackedId = 0;
        trackedAt = 0;
        motionDeltas.length = 0;
      }
      lastTickMs = performance.now() - started;
      return (
        scheduler.items.length === 0 &&
        scheduler.fixed.length === 0 &&
        scheduler.pending.length === 0
      );
    },
    /** 命中检测坐标相对画布左上角；时钟取最近一帧，与绘制位置一致。 */
    setHover(x, y) {
      if (destroyed || !enabled || clock <= 0) return;
      const hit = scheduler.hitTest(x, y, clock);
      if (hit === hovered) return;
      if (hovered) scheduler.unfreeze(hovered, clock);
      hovered = hit;
      if (hovered) scheduler.freeze(hovered, clock);
    },
    clearHover() {
      if (!hovered || clock <= 0) return;
      scheduler.unfreeze(hovered, clock);
      hovered = null;
    },
    setEnabled(value) {
      enabled = Boolean(value);
      // 关闭期间没有 tick，恢复后入队时间按首帧重算，避免旧时钟把新弹幕判成超时。
      clock = 0;
      if (!enabled) {
        hovered = null;
        scheduler.clear();
        backend.clear();
      }
    },
    clear() {
      hovered = null;
      scheduler.clear();
      backend.clear();
    },
    /** 字体就绪：位图要按最终字形重新光栅化。 */
    fontsReady() {
      resetTextCache();
    },
    stats() {
      return {
        sent: scheduler.sent,
        active: scheduler.items.length + scheduler.fixed.length,
        queued: scheduler.pending.length,
        dropped: scheduler.dropped,
        cached: tex.size,
        tick: Math.round(lastTickMs * 10) / 10,
        // GPU 合成耗时：null 表示后端不支持时间戳查询，不是 0。
        gpuMs: backend.state?.gpuMs ?? null,
        canvasWidth: backend.state?.deviceWidth || 0,
        canvasHeight: backend.state?.deviceHeight || 0,
        dpr: backend.state?.dpr || 1,
        texDpr,
        canvasScale: backend.state?.dpr && texDpr ? canvasDpr / texDpr : 1,
        drawFps,
        motionJitter: jitterOf(motionDeltas, 20),
        submitJitter: peakJitterOf(submitGaps),
        latency: scheduler.latencyStats(),
        dropRate: scheduler.recentDropRate(),
        congestionWindowMs: scheduler.congestionWindowMs,
      };
    },
    destroy() {
      destroyed = true;
      scheduler.clear();
      tex.clear();
      for (const entry of images.values()) entry.bitmap?.close?.();
      images.clear();
      backend.destroy?.();
    },
    get items() {
      return scheduler.items;
    },
    get fixed() {
      return scheduler.fixed;
    },
    get settings() {
      return settings;
    },
    get clock() {
      return clock;
    },
  };

  return api;
}
