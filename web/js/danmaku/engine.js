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

/// 重复弹幕合并：按这串文字预留计数宽度，显示时只换数字，正文位置不变。
const COUNT_RESERVE = ' ×999';
/// 合并显示上限，与预留宽度一致。
const COUNT_MAX = 999;
/// 合并表的条数上限，超出按最早入表淘汰。
const MERGE_LIMIT = 400;
/// 合并表过期清理的间隔。与轨道回收同频，不必每帧遍历。
const MERGE_PRUNE_INTERVAL = 500;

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
  // 出帧节拍：渲染线程相邻两帧的墙钟间隔，按最近 1 秒取窗口。
  let lastSubmitAt = 0;
  const submitGaps = [];
  const SUBMIT_WINDOW_MS = 1000;

  /// 表情位图：由主线程加载后转交，未就绪的弹幕不上屏。
  /// 位图所有权在引擎里，淘汰、覆盖与销毁都要 close。
  const images = new Map();

  /// 重复弹幕合并：合并键 → 屏上那条。条目离场或窗口过期就摘掉，下次从 ×1 重新计。
  const merges = new Map();

  /// 计数变过、位图还没跟上的条目。只有命中合并才入列，避免每帧遍历整张合并表。
  const dirtyMerges = new Set();
  let lastMergePrune = 0;

  /// 这条还能接新计数：排队的等满等待上限，上屏的看是否还在屏上。
  /// 合并只由在屏时长决定，判定窗口仅作用于重复过滤。
  function mergeable(item) {
    if (!item.born) return clock - (item.at || clock) <= scheduler.state.maxWait;
    return item.exitAt > clock;
  }

  /// 命中屏上同一条：计数加一，返回 true。
  function mergeInto(key) {
    const item = merges.get(key);
    if (!item) return false;
    if (!mergeable(item)) {
      merges.delete(key);
      return false;
    }
    item.count = Math.min(COUNT_MAX, item.count + 1);
    dirtyMerges.add(item);
    return true;
  }

  /// 只重建计数变过的位图；新位图没好就继续用旧的，下一帧再试。
  function refreshMerges() {
    if (!dirtyMerges.size) return;
    for (const item of dirtyMerges) {
      // 已离场：位图不必再重建，等 pruneMerges 摘掉这条。
      if (!mergeable(item) || prepare(item)) dirtyMerges.delete(item);
    }
  }

  /// 摘掉离场的合并键。合并表只在命中时写入，清理按固定间隔跑。
  function pruneMerges(now) {
    if (now - lastMergePrune < MERGE_PRUNE_INTERVAL) return;
    lastMergePrune = now;
    for (const [key, item] of merges) {
      if (!mergeable(item)) merges.delete(key);
    }
  }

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
  /// 重复合并的条目在正文后预留计数宽度，计数变化不影响 `w`，调度器不用重算轨道与离场时间。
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
      // 本地弹幕（只在本机显示）加一圈主题色边框，颜色由发送方在主线程取好传进来。
      box: message.local ? String(message.box || '') : '',
    };
    const mergeKey = settings.merge ? String(message.mergeKey || '') : '';
    const baseSize = tex.measure(segs, style);
    const size = mergeKey ? tex.measure([...segs, { type: 'text', text: COUNT_RESERVE }], style) : baseSize;
    return {
      id: ++seq,
      kind,
      segs,
      style,
      size,
      w: size.w,
      h: size.h,
      // 合并计数：屏上条数、已画进位图的条数、预留的计数宽度。
      count: 1,
      countDrawn: 1,
      countW: size.w - baseSize.w,
      mergeKey,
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

  /// 合并条目的正文：计数从第 2 条起标在尾部。
  function segsOf(item) {
    if (!item.countW || item.count < 2) return item.segs;
    return [...item.segs, { type: 'text', text: ` ×${Math.min(COUNT_MAX, item.count)}` }];
  }

  /// 位图就绪才能上屏；表情图未加载或本帧光栅化预算用完时留到下一帧。
  /// 计数变化会重建位图，新位图就绪前继续用旧的那张。
  function prepare(item) {
    if (item.tex && item.countDrawn === item.count) return true;
    // DOM 后端直接排版文本与表情，不需要位图，也就不必等表情图加载。
    if (backend.needsBitmap === false) {
      item.countDrawn = item.count;
      return true;
    }
    for (const url of item.images) {
      const entry = images.get(url);
      if (entry && !entry.ready && !entry.failed) return false;
    }
    const entry = tex.build(segsOf(item), item.style, item.size, (url) => images.get(url)?.bitmap || null);
    if (!entry || !entry.bitmapDone) return false;
    item.tex = entry;
    item.countDrawn = item.count;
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
    tex.setPerf?.(settings.perf, settings.texCache);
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

  /// 间隔抖动率 = 平均绝对偏差 / 平均间隔 × 100：持续不规则才升高，
  /// 单帧离群只占一个样本（用最大偏差时，健康的 165Hz 也会被一帧断档顶到上百）。
  function jitterOf(values, minSamples = 20) {
    if (values.length < minSamples) return null;
    let sum = 0;
    for (const d of values) sum += d;
    const mean = sum / values.length;
    if (mean <= 0) return 0;
    let dev = 0;
    for (const d of values) dev += Math.abs(d - mean);
    return Math.round((dev / values.length / mean) * 1000) / 10;
  }

  /// 间隔超过中位数 1.5 倍的帧占比（%）：偶发断档的直观计数。
  function spikeRate(values, minSamples = 20) {
    if (values.length < minSamples) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1];
    if (median <= 0) return 0;
    let spikes = 0;
    for (const v of values) if (v > median * 1.5) spikes += 1;
    return Math.round((spikes / values.length) * 1000) / 10;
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
      if (settings.merge && message.mergeKey && mergeInto(message.mergeKey)) return;
      const item = createItem(message);
      if (!item) return;
      scheduler.push(item, clock);
      if (item.mergeKey) {
        merges.set(item.mergeKey, item);
        if (merges.size > MERGE_LIMIT) {
          for (const key of merges.keys()) {
            if (merges.size <= MERGE_LIMIT) break;
            merges.delete(key);
          }
        }
      }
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
      refreshMerges();
      pruneMerges(now);
      backend.render(
        scheduler.items,
        scheduler.fixed,
        now,
        clamp((Number(settings.opacity) || 95) / 100, 0.1, 1),
      );
      if (backend.state?.count > 0) drawFrames += 1;
      // 出帧节拍按每次 tick 统计。只记「画了弹幕的帧」会把空帧跨过去，
      // 下一次记录变成两三倍间隔，制造并不存在的断档。
      if (lastSubmitAt > 0) {
        const gap = started - lastSubmitAt;
        // 超过 100ms 是停帧后的重新起帧，不是出帧抖动。
        if (gap > 0 && gap < 100) {
          submitGaps.push({ at: started, gap });
          while (submitGaps.length && started - submitGaps[0].at > SUBMIT_WINDOW_MS) submitGaps.shift();
        }
      }
      lastSubmitAt = started;
      // 出帧率按墙钟统计：平滑时钟在欠账追赶时会拉长窗口，导致读数偏低。
      const wallNow = performance.now();
      if (!fpsWindow) fpsWindow = wallNow;
      if (wallNow - fpsWindow >= 1000) {
        drawFps = Math.round((drawFrames * 1000) / (wallNow - fpsWindow));
        drawFrames = 0;
        fpsWindow = wallNow;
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
        merges.clear();
        dirtyMerges.clear();
        lastMergePrune = 0;
        backend.clear();
      }
    },
    clear() {
      hovered = null;
      scheduler.clear();
      merges.clear();
      dirtyMerges.clear();
      lastMergePrune = 0;
      backend.clear();
    },
    /** 字体就绪：位图要按最终字形重新光栅化。 */
    fontsReady() {
      resetTextCache();
    },
    stats() {
      const gaps = submitGaps.map((sample) => sample.gap);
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
        submitJitter: jitterOf(gaps),
        submitSpikes: spikeRate(gaps),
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
