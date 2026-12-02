// 弹幕层：调度、位图缓存、渲染三块组装成对外接口。
// 时钟用单调墙钟，与视频状态无关。

import { FALLBACK_CONFIG, BIG_EMOJI_LINE_OPTIONS, LINE_HEIGHT_RATIO, PERF_PROFILES } from './config.js';
import { createScheduler, lineHeightFor } from './scheduler.js';
import { createTextCache } from './tex.js';
import { createBackend2D } from './backend-2d.js';

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/// 界面字体取自 body 计算后的 font-family。
function themeFontFamily() {
  try {
    const value = getComputedStyle(document.body).fontFamily;
    if (value && value.trim()) return value;
  } catch {
    /* 取不到就用下面的兜底 */
  }
  return '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif';
}

/**
 * 创建一个弹幕层。
 * @param {HTMLElement} container 弹幕容器（.danmaku-layer）
 * @param {HTMLVideoElement} _video 播放器元素，保留参数以兼容调用方
 * @param {object} config 初始弹幕设置，避免建好再重建一次
 */
export function createDanmakuLayer(container, _video, config = null) {
  const host = document.createElement('div');
  host.className = 'danmaku-canvas-host';
  const canvas = document.createElement('canvas');
  canvas.className = 'danmaku-canvas';
  host.appendChild(canvas);
  container.appendChild(host);

  let settings = { ...FALLBACK_CONFIG, ...(config || {}) };
  let enabled = true;
  let destroyed = false;
  let seq = 0;
  let familyCache = null;
  let hovered = null;
  let raf = 0;
  let lastPaint = 0;

  const scheduler = createScheduler({ maxWait: Number(settings.queueWait) || 1200 });
  const tex = createTextCache({ dpr: 1 });
  const backend = createBackend2D(canvas);

  /// 表情图：加载完成前该条弹幕不上屏。
  const images = new Map();

  function ensureImage(url) {
    const known = images.get(url);
    if (known) return known;
    const entry = { img: null, ready: false, failed: false };
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      entry.img = image;
      entry.ready = true;
    };
    image.onerror = () => {
      entry.failed = true;
    };
    image.src = url;
    images.set(url, entry);
    if (images.size > 300) {
      const oldest = images.keys().next().value;
      if (oldest !== url) images.delete(oldest);
    }
    return entry;
  }

  function profile() {
    return PERF_PROFILES[settings.perf] || PERF_PROFILES.balanced;
  }

  function fontFamilyFor() {
    if (familyCache) return familyCache;
    const family = String(settings.fontFamily || '').trim();
    familyCache = family ? `"${family}", ${themeFontFamily()}` : themeFontFamily();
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
  function fitEmoticon(width, height, fontSize, lines, slotH) {
    const rawWidth = Math.max(1, Number(width) || 20);
    const rawHeight = Math.max(1, Number(height) || 20);
    const big = lines > 0;
    const nextHeight = big
      ? slotH * lines
      : Math.max(12, Math.round(fontSize * LINE_HEIGHT_RATIO * 0.92));
    const nextWidth = (rawWidth / rawHeight) * nextHeight;
    // 横条表情限宽：大表情 10 字宽、小表情 8 字宽，超出时等比缩小。
    const maxWidth = fontSize * (big ? 10 : 8);
    if (nextWidth > maxWidth) {
      const scale = maxWidth / nextWidth;
      return { w: Math.max(1, Math.round(maxWidth)), h: Math.max(1, Math.round(nextHeight * scale)) };
    }
    return { w: Math.max(1, Math.round(nextWidth)), h: Math.max(1, Math.round(nextHeight)) };
  }

  /// 把正文切成文本段与表情段；关闭表情时整条按文本处理。
  function buildSegs(message, fontSize, slotH) {
    const text = message.text == null ? '' : String(message.text);
    const list = Array.isArray(message.emoticons) ? message.emoticons : [];
    if (!text) return [];
    if (settings.emoji === false || !list.length) return [{ type: 'text', text }];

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
      ensureImage(hit.url);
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
    const entry = tex.build(item.segs, item.style, item.size, (url) => images.get(url)?.img || null);
    if (!entry) return false;
    item.tex = entry;
    return true;
  }

  function applyConfig() {
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    const slotH = currentSlotH();
    const area = clamp(Number(settings.area) || 40, 10, 100);
    const lines = Math.max(1, Number(settings.lines) || 10);
    const regionH = Math.min((height * area) / 100, Math.max(slotH, lines * slotH));
    const perf = profile();
    const dpr = Math.min(window.devicePixelRatio || 1, perf.dprCap);
    tex.setDpr(dpr);
    backend.resize(width, height, dpr);
    scheduler.configure({
      width,
      height,
      slotH,
      regionH,
      minSpace: perf.minSpace,
      duration: clamp(Number(settings.speed) || 8, 3, 20),
      maxWait: clamp(Number(settings.queueWait) || 1200, 200, 10000),
    });
  }

  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (destroyed || !enabled) return;
    const fps = Number(settings.fps) || 0;
    const interval = fps >= 10 ? 1000 / fps : 0;
    if (interval && lastPaint && now - lastPaint < interval * 0.9) return;
    lastPaint = now;
    tex.tick(now);
    scheduler.step(now, prepare);
    backend.render(scheduler.items, scheduler.fixed, now, clamp((Number(settings.opacity) || 95) / 100, 0.1, 1));
  }

  // ------------------------------------------------------------ 悬停暂停

  function updateHover(event) {
    if (destroyed) return;
    const rect = host.getBoundingClientRect();
    const now = performance.now();
    const hit = scheduler.hitTest(event.clientX - rect.left, event.clientY - rect.top, now);
    if (hit === hovered) return;
    if (hovered) scheduler.unfreeze(hovered, now);
    hovered = hit;
    if (hovered) scheduler.freeze(hovered, now);
  }

  function clearHover() {
    if (!hovered) return;
    scheduler.unfreeze(hovered, performance.now());
    hovered = null;
  }

  // 容器本身不接收指针事件，监听挂到父级。
  const hoverTarget = container.parentElement || container;
  hoverTarget.addEventListener('mousemove', updateHover, { passive: true });
  hoverTarget.addEventListener('mouseleave', clearHover, { passive: true });

  // ------------------------------------------------------------ 尺寸

  let resizeHandle = 0;
  const observer = new ResizeObserver(() => {
    if (resizeHandle) return;
    resizeHandle = requestAnimationFrame(() => {
      resizeHandle = 0;
      applyConfig();
    });
  });
  observer.observe(host);

  applyConfig();
  raf = requestAnimationFrame(loop);

  // 字体就绪后位图要按最终字形重新光栅化。
  document.fonts?.ready.then(() => {
    if (destroyed) return;
    familyCache = null;
    tex.clear();
  }).catch(() => {});

  const api = {
    /** 应用新的弹幕设置；已上屏的弹幕保持原有快照。 */
    update(next) {
      const previous = settings;
      settings = { ...FALLBACK_CONFIG, ...(next || {}) };
      if (previous.fontFamily !== settings.fontFamily) familyCache = null;
      if (previous.fps !== settings.fps) lastPaint = 0;
      applyConfig();
    },
    /** 立刻交给调度；放不下时排队，超过等待上限才丢弃。 */
    send(message) {
      if (destroyed || !enabled) return;
      const item = createItem(message);
      if (!item) return;
      scheduler.push(item);
    },
    /** 开关弹幕 */
    setEnabled(value) {
      enabled = Boolean(value);
      if (!enabled) {
        clearHover();
        scheduler.clear();
        backend.clear();
      }
    },
    /** 清空屏上与队列 */
    clear() {
      clearHover();
      scheduler.clear();
      backend.clear();
    },
    /** 直播流重连：清空并保留设置 */
    reset() {
      api.clear();
    },
    /** 立即回收已过期的弹幕，返回清掉的条数 */
    prune() {
      const before = scheduler.pruned;
      scheduler.prune(performance.now(), true);
      return scheduler.pruned - before;
    },
    get sent() {
      return scheduler.sent;
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      raf = 0;
      if (resizeHandle) cancelAnimationFrame(resizeHandle);
      resizeHandle = 0;
      observer.disconnect();
      hoverTarget.removeEventListener('mousemove', updateHover);
      hoverTarget.removeEventListener('mouseleave', clearHover);
      scheduler.clear();
      tex.clear();
      images.clear();
      host.remove();
    },
  };

  host.__danmaku = {
    get sent() {
      return scheduler.sent;
    },
    get queued() {
      return scheduler.pending.length;
    },
    get active() {
      return scheduler.items.length + scheduler.fixed.length;
    },
    get dropped() {
      return scheduler.dropped;
    },
    get pruned() {
      return scheduler.pruned;
    },
    get cached() {
      return tex.size;
    },
    get config() {
      return settings;
    },
    get items() {
      return scheduler.items;
    },
    get fixed() {
      return scheduler.fixed;
    },
    /// 坐标相对画布左上角，返回命中的弹幕。
    hitTest(x, y) {
      return scheduler.hitTest(x, y, performance.now());
    },
    get engine() {
      return backend;
    },
    send(message) {
      api.send(message);
    },
    update(config) {
      api.update(config);
    },
    prune() {
      return api.prune();
    },
  };

  return api;
}
