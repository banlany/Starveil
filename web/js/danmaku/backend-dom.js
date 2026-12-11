// 主线程 DOM 渲染：每条弹幕一个绝对定位节点，滚动由 Web Animations API 驱动
// `transform: translate3d()`。动画整段交给合成器线程，主线程不再逐帧光栅化与清屏，
// 主线程忙于解复用、GC 时弹幕照样按屏幕刷新率平滑移动。
// 与 Canvas 后端不同，文本由浏览器直接排版，不需要位图缓存。

/// 节点池上限：离场节点隐藏后留作复用，避免持续增删 DOM。
const MAX_POOL = 240;
/// 滚动终点在文字宽度之外的余量：量宽与排版宽度的误差、描边外扩靠它兜住。
const END_MARGIN = 16;

/// 描边用四向阴影近似：canvas 后端画的是外描边，这里不能超出字形太多。
/// 结果按宽度缓存：同一档描边宽度返回同一个字符串，逐条写样式时可以直接比较引用。
const strokeCache = new Map();

function strokeShadow(width) {
  const value = Number(width) || 0;
  if (value <= 0) return 'none';
  const cached = strokeCache.get(value);
  if (cached) return cached;
  const step = Math.min(4, value);
  const shadow = [
    `-${step}px 0 0 #000`,
    `${step}px 0 0 #000`,
    `0 -${step}px 0 #000`,
    `0 ${step}px 0 #000`,
  ].join(', ');
  strokeCache.set(value, shadow);
  return shadow;
}

/**
 * 创建 DOM 渲染后端。
 * @param {HTMLElement} host 弹幕容器（.danmaku-canvas-host）
 */
export function createBackendDom(host) {
  const stage = document.createElement('div');
  stage.className = 'danmaku-dom-stage';
  host.appendChild(stage);

  const state = {
    dpr: 1,
    width: 0,
    height: 0,
    deviceWidth: 0,
    deviceHeight: 0,
    count: 0,
    gpuMs: null,
  };
  // item.id → { node, anim, frozen, done, seen }
  const live = new Map();
  const pool = [];
  let opacity = 1;
  // 帧序号：每帧自增，用 rec.seen 判断某条弹幕是否还在屏上。
  let frameSeq = 0;

  function acquire() {
    const pooled = pool.pop();
    if (pooled) return pooled;
    const node = document.createElement('div');
    node.className = 'danmaku-dom-item';
    stage.appendChild(node);
    return node;
  }

  /// 归还节点。cancelled 为 true 表示调用方已经停过动画，不必再查一遍。
  /// getAnimations 会强制刷新动画时间线，每帧都调是白花的时间。
  function release(node, cancelled = false) {
    // 归还前停掉动画：隐藏起来的节点若还挂着动画，合成器仍会持续跑它。
    if (!cancelled && node.getAnimations) {
      for (const anim of node.getAnimations()) anim.cancel();
    }
    node.style.visibility = 'hidden';
    node.textContent = '';
    if (pool.length < MAX_POOL) pool.push(node);
    else node.remove();
  }

  /// 样式只写变化的项：节点来自池里，同一场直播内字号、字体、描边宽度基本不变。
  function applyStyle(node, style) {
    const css = node.style;
    if (node.__dmSize !== style.fontSize) {
      css.fontSize = `${style.fontSize}px`;
      node.__dmSize = style.fontSize;
    }
    if (node.__dmSlot !== style.slotH) {
      css.lineHeight = `${style.slotH}px`;
      node.__dmSlot = style.slotH;
    }
    if (node.__dmFamily !== style.fontFamily) {
      css.fontFamily = style.fontFamily;
      node.__dmFamily = style.fontFamily;
    }
    if (node.__dmWeight !== style.weight) {
      css.fontWeight = style.weight;
      node.__dmWeight = style.weight;
    }
    if (node.__dmColor !== style.color) {
      css.color = style.color;
      node.__dmColor = style.color;
    }
    const shadow = strokeShadow(style.strokeWidth);
    if (node.__dmShadow !== shadow) {
      css.textShadow = shadow;
      node.__dmShadow = shadow;
    }
    // 本地弹幕的主题色方框：box-shadow 不参与排版，弹幕宽度不变。
    // 内层 3px 淡填充贴着文字，外层 5.5px 实色只露出 2.5px，等同画布后端的「间距 + 边框」。
    const box = style.box
      ? `0 0 0 3px color-mix(in srgb, ${style.box} 16%, transparent), 0 0 0 5.5px ${style.box}`
      : 'none';
    if (node.__dmBox !== box) {
      css.boxShadow = box;
      node.__dmBox = box;
    }
  }

  /// 文本段与表情段混排：与 canvas 后端的 segs 结构一一对应。
  /// 返回合并计数的定宽 span（没有计数时为 null），之后只改它的文字。
  function paint(node, item) {
    applyStyle(node, item.style);
    for (const seg of item.segs) {
      if (seg.type === 'image') {
        const img = document.createElement('img');
        img.src = seg.url;
        img.draggable = false;
        img.style.width = `${seg.w}px`;
        img.style.height = `${seg.h}px`;
        img.style.verticalAlign = 'middle';
        node.appendChild(img);
      } else {
        node.appendChild(document.createTextNode(seg.text));
      }
    }
    let countSpan = null;
    if (item.countW > 0) {
      countSpan = document.createElement('span');
      countSpan.className = 'danmaku-dom-count';
      countSpan.style.width = `${Math.round(item.countW)}px`;
      countSpan.textContent = item.count >= 2 ? ` ×${item.count}` : '';
      node.appendChild(countSpan);
    }
    node.style.visibility = 'visible';
    return countSpan;
  }

  function startScroll(rec, item, now) {
    const { node } = rec;
    const x = item.W - (item.v * (now - item.born)) / 1000;
    const end = -item.w - END_MARGIN;
    const duration = Math.max(16, Math.round(((x - end) / Math.max(1, item.v)) * 1000));
    const from = `translate3d(${x}px, ${item.top}px, 0)`;
    const to = `translate3d(${end}px, ${item.top}px, 0)`;
    node.style.transform = from;
    const anim = node.animate(
      [{ transform: from }, { transform: to }],
      { duration, easing: 'linear', fill: 'forwards' },
    );
    // 动画到终点不代表引擎已摘除，退出仍由 scheduler 的 exitAt 决定。
    anim.onfinish = () => {
      if (rec.anim === anim) rec.done = true;
    };
    rec.anim = anim;
    rec.done = false;
    rec.W = item.W;
    rec.born = item.born;
  }

  function fixedX(item) {
    return Math.max(0, (state.width - item.w) / 2);
  }

  function startFixed(rec, item) {
    const x = fixedX(item);
    rec.node.style.transform = `translate3d(${x}px, ${item.top}px, 0)`;
    rec.anim = null;
    rec.x = x;
  }

  function sync(item, now) {
    if (item.exitAt <= now) return false;
    let rec = live.get(item.id);
    if (!rec) {
      const node = acquire();
      const countSpan = paint(node, item);
      rec = { node, countSpan, count: item.count, anim: null, frozen: false, done: false, seen: frameSeq };
      live.set(item.id, rec);
      if (item.kind === 'scroll') startScroll(rec, item, now);
      else startFixed(rec, item);
      return true;
    }
    rec.seen = frameSeq;
    // 合并计数只换尾部 span 的文字，节点宽度与动画不动。
    if (rec.countSpan && rec.count !== item.count) {
      rec.count = item.count;
      rec.countSpan.textContent = item.count >= 2 ? ` ×${item.count}` : '';
    }
    // 画布尺寸变过：滚动弹幕按新行程重启动画，固定弹幕重新居中。
    // 只重建动画，不释放节点、不重排文字。
    if (item.kind === 'scroll') {
      if (rec.W !== item.W || rec.born !== item.born) {
        rec.anim?.cancel();
        startScroll(rec, item, now);
      }
    } else {
      const x = fixedX(item);
      if (rec.x !== x) startFixed(rec, item);
    }
    // 悬停暂停：合成器动画暂停后位置停住，恢复时从原地继续。
    if (rec.anim && !rec.done) {
      const frozen = item.frozenAt > 0;
      if (frozen && !rec.frozen) {
        rec.anim.pause();
        rec.frozen = true;
      } else if (!frozen && rec.frozen) {
        rec.anim.play();
        rec.frozen = false;
      }
    }
    return true;
  }

  function render(items, fixed, now, alpha) {
    if (alpha !== opacity) {
      opacity = alpha;
      stage.style.opacity = String(alpha);
    }
    frameSeq += 1;
    let count = 0;
    for (const item of items) if (sync(item, now)) count += 1;
    for (const item of fixed) if (sync(item, now)) count += 1;
    for (const [id, rec] of live) {
      if (rec.seen === frameSeq) continue;
      rec.anim?.cancel();
      release(rec.node, true);
      live.delete(id);
    }
    state.count = count;
  }

  function resize(width, height, dpr) {
    const nextWidth = Math.max(1, width);
    const nextHeight = Math.max(1, height);
    if (nextWidth === state.width && nextHeight === state.height) return;
    state.width = nextWidth;
    state.height = nextHeight;
    // DOM 按 CSS 像素排布，设备像素比交给合成器；这里只留给统计面板读。
    state.deviceWidth = Math.round(nextWidth);
    state.deviceHeight = Math.round(nextHeight);
    state.dpr = Math.max(1, Math.min(3, Number(dpr) || 1));
  }

  function clear() {
    for (const rec of live.values()) {
      rec.anim?.cancel();
      release(rec.node, true);
    }
    live.clear();
    // 池里的节点也扫一遍：上一轮若有动画在归还后才落地，会留在隐藏节点上。
    for (const node of pool) {
      if (node.getAnimations) {
        for (const anim of node.getAnimations()) anim.cancel();
      }
    }
    state.count = 0;
  }

  return {
    name: 'dom',
    // 引擎据此跳过位图生成与表情图等待。
    needsBitmap: false,
    resize,
    setSourceScale() {},
    render,
    clear,
    state,
    destroy() {
      clear();
      for (const node of pool) node.remove();
      pool.length = 0;
      stage.remove();
    },
  };
}
