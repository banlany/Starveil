// 成条：样式与尺寸快照、表情分段、位图准备与重复合并计数。
// 快照在入队时固定，之后只读；实时状态（设置、时钟、表情表）从 ctx 读，
// 字段说明见 engine/index.js 的 createEngine。

import {
  BIG_EMOJI_LINE_OPTIONS,
  clamp,
  FALLBACK_CONFIG,
  LINE_HEIGHT_RATIO,
  PERF_PROFILES,
} from '../config.js';
import { lineHeightFor } from '../scheduler/index.js';
import { plainEmoticonText } from '../emoticon-text.js';

/// 重复弹幕合并：按这串文字预留计数宽度，显示时只换数字，正文位置不变。
const COUNT_RESERVE = ' ×999';
/// 合并显示上限，与预留宽度一致。
const COUNT_MAX = 999;
/// 合并表的条数上限，超出按最早入表淘汰。
const MERGE_LIMIT = 400;
/// 合并表过期清理的间隔。与轨道回收同频，不必每帧遍历。
const MERGE_PRUNE_INTERVAL = 500;

export function createItems(ctx) {
  function profile() {
    return PERF_PROFILES[ctx.settings.perf] || PERF_PROFILES.balanced;
  }

  function fontFamilyFor() {
    if (ctx.familyCache) return ctx.familyCache;
    const family = String(ctx.settings.fontFamily || '').trim();
    ctx.familyCache = family ? `"${family}", ${ctx.bodyFamily}` : ctx.bodyFamily;
    return ctx.familyCache;
  }

  function strokeWidthFor() {
    if (profile().noStroke) return 0;
    if (!ctx.settings.stroke) return 0;
    return Math.max(0, Number(ctx.settings.strokeWidth) || 0);
  }

  function currentSlotH() {
    return lineHeightFor(clamp(Number(ctx.settings.font) || FALLBACK_CONFIG.font, 12, 48));
  }

  /// 大表情占几行，按当前可用槽数收窄。
  function bigEmojiLines(slotH) {
    const raw = Math.round(Number(ctx.settings.bigEmojiLines) || 2);
    const lines = clamp(raw, 1, BIG_EMOJI_LINE_OPTIONS.length);
    const capacity = Math.max(1, Math.floor(ctx.scheduler.state.regionH / slotH) || 1);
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
    if (ctx.settings.emoji === false) return [{ type: 'text', text: plainEmoticonText(message) }];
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
      if (ctx.onImageNeeded) ctx.onImageNeeded(hit.url);
      // 图由主线程异步加载：先登记占位，`prepare` 才会等图到位再光栅化。
      // 没有占位时 `prepare` 查不到这个 url，位图会当场按「无图」生成并被缓存，表情永久缺失。
      if (!ctx.images.has(hit.url)) ctx.images.set(hit.url, { bitmap: null, ready: false, failed: false });
      cursor = hit.at + hit.key.length;
    }
    if (cursor < text.length) segs.push({ type: 'text', text: text.slice(cursor) });
    return segs.filter((seg) => seg.type === 'image' || seg.text);
  }

  /// 生成一条待上屏的弹幕：样式与尺寸在入队时固定，之后只读。
  /// 重复合并的条目在正文后预留计数宽度，计数变化不影响 `w`，调度器不用重算轨道与离场时间。
  function createItem(message) {
    const { settings, tex } = ctx;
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
      id: ++ctx.seq,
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
    if (ctx.backend.needsBitmap === false) {
      item.countDrawn = item.count;
      return true;
    }
    for (const url of item.images) {
      const entry = ctx.images.get(url);
      if (entry && !entry.ready && !entry.failed) return false;
    }
    const entry = ctx.tex.build(segsOf(item), item.style, item.size, (url) => ctx.images.get(url)?.bitmap || null);
    if (!entry || !entry.bitmapDone) return false;
    item.tex = entry;
    item.countDrawn = item.count;
    ctx.backend.upload?.(entry);
    return true;
  }

  /// 这条还能接新计数：排队的等满等待上限，上屏的看是否还在屏上。
  /// 合并只由在屏时长决定，判定窗口仅作用于重复过滤。
  function mergeable(item) {
    if (!item.born) return ctx.clock - (item.at || ctx.clock) <= ctx.scheduler.state.maxWait;
    return item.exitAt > ctx.clock;
  }

  /// 命中屏上同一条：计数加一，返回 true。
  function mergeInto(key) {
    const item = ctx.merges.get(key);
    if (!item) return false;
    if (!mergeable(item)) {
      ctx.merges.delete(key);
      return false;
    }
    item.count = Math.min(COUNT_MAX, item.count + 1);
    ctx.dirtyMerges.add(item);
    return true;
  }

  /// 只重建计数变过的位图；新位图没好就继续用旧的，下一帧再试。
  function refreshMerges() {
    if (!ctx.dirtyMerges.size) return;
    for (const item of ctx.dirtyMerges) {
      // 已离场：位图不必再重建，等 pruneMerges 摘掉这条。
      if (!mergeable(item) || prepare(item)) ctx.dirtyMerges.delete(item);
    }
  }

  /// 摘掉离场的合并键。合并表只在命中时写入，清理按固定间隔跑。
  function pruneMerges(now) {
    if (now - ctx.lastMergePrune < MERGE_PRUNE_INTERVAL) return;
    ctx.lastMergePrune = now;
    for (const [key, item] of ctx.merges) {
      if (!mergeable(item)) ctx.merges.delete(key);
    }
  }

  /// 淘汰最久未用的位图。待上屏条目仍引用的地址保留，避免生成位图时取到空图。
  function evictImages(keepUrl) {
    if (ctx.images.size <= 300) return;
    const used = new Set();
    for (const item of ctx.scheduler.pending) {
      for (const url of item.images) used.add(url);
    }
    for (const [url, entry] of ctx.images) {
      if (ctx.images.size <= 300) break;
      if (url === keepUrl || used.has(url)) continue;
      entry.bitmap?.close?.();
      ctx.images.delete(url);
    }
  }

  /// 立刻交给调度；放不下时排队，超过等待上限才丢弃。
  function send(message) {
    if (ctx.settings.merge && message.mergeKey && mergeInto(message.mergeKey)) return;
    const item = createItem(message);
    if (!item) return;
    ctx.scheduler.push(item, ctx.clock);
    if (item.mergeKey) {
      ctx.merges.set(item.mergeKey, item);
      if (ctx.merges.size > MERGE_LIMIT) {
        for (const key of ctx.merges.keys()) {
          if (ctx.merges.size <= MERGE_LIMIT) break;
          ctx.merges.delete(key);
        }
      }
    }
  }

  /// 表情图就绪。
  function setImage(url, bitmap) {
    const known = ctx.images.get(url);
    if (known) {
      known.bitmap?.close?.();
      known.bitmap = bitmap;
      known.ready = true;
      known.failed = false;
    } else {
      ctx.images.set(url, { bitmap, ready: true, failed: false });
    }
    evictImages(url);
  }

  function failImage(url) {
    const known = ctx.images.get(url);
    if (known) known.failed = true;
    else {
      ctx.images.set(url, { bitmap: null, ready: false, failed: true });
      evictImages(url);
    }
  }

  /// 字体栈变化后重做位图。屏上弹幕保留自己的位图直到离场。
  function resetTextCache() {
    ctx.familyCache = null;
    ctx.tex.clear();
    ctx.backend.clearCache?.();
  }

  return {
    profile,
    currentSlotH,
    prepare,
    refreshMerges,
    pruneMerges,
    send,
    setImage,
    failImage,
    resetTextCache,
  };
}
