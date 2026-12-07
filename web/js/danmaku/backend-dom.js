// 主线程 DOM 渲染：每条弹幕一个绝对定位节点，滚动由 Web Animations API 驱动
// `transform: translate3d()`。动画整段交给合成器线程，主线程不再逐帧光栅化与清屏，
// 主线程忙于解复用、GC 时弹幕照样按屏幕刷新率平滑移动。
// 与 Canvas 后端不同，文本由浏览器直接排版，不需要位图缓存。

/// 节点池上限：离场节点隐藏后留作复用，避免持续增删 DOM。
const MAX_POOL = 240;
/// 滚动终点在文字宽度之外的余量：量宽与排版宽度的误差、描边外扩靠它兜住。
const END_MARGIN = 16;

/// 描边用四向阴影近似：canvas 后端画的是外描边，这里不能超出字形太多。
function strokeShadow(width) {
  const value = Number(width) || 0;
  if (value <= 0) return 'none';
  const step = Math.min(4, value);
  return [
    `-${step}px 0 0 #000`,
    `${step}px 0 0 #000`,
    `0 -${step}px 0 #000`,
    `0 ${step}px 0 #000`,
  ].join(', ');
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
  // 尺寸变化后所有动画的起点与终点都失效：下一帧按新宽度重建。
  let rebuild = false;
  // 帧序号：每帧自增，用 rec.seen 判断某条弹幕是否还在屏上。
  let frameSeq = 0;

  function acquire() {
    const pooled = pool.pop();
    if (pooled) {
      pooled.style.display = '';
      return pooled;
    }
    const node = document.createElement('div');
    node.className = 'danmaku-dom-item';
    stage.appendChild(node);
    return node;
  }

  function release(node) {
    // 归还前停掉动画：隐藏起来的节点若还挂着动画，合成器仍会持续跑它。
    if (node.getAnimations) for (const anim of node.getAnimations()) anim.cancel();
    node.style.visibility = 'hidden';
    node.style.transform = 'translate3d(0, -9999px, 0)';
    node.textContent = '';
    if (pool.length < MAX_POOL) pool.push(node);
    else node.remove();
  }

  /// 文本段与表情段混排：与 canvas 后端的 segs 结构一一对应。
  /// 返回合并计数的定宽 span（没有计数时为 null），之后只改它的文字。
  function paint(node, item) {
    node.textContent = '';
    const css = node.style;
    const style = item.style;
    css.fontSize = `${style.fontSize}px`;
    css.fontFamily = style.fontFamily;
    css.fontWeight = style.weight;
    css.color = style.color;
    css.lineHeight = `${style.slotH}px`;
    css.textShadow = strokeShadow(style.strokeWidth);
    // 本地弹幕的主题色方框：box-shadow 不参与排版，弹幕宽度不变。
    // 内层 3px 淡填充贴着文字，外层 5.5px 实色只露出 2.5px，等同画布后端的「间距 + 边框」。
    css.boxShadow = style.box
      ? `0 0 0 3px color-mix(in srgb, ${style.box} 16%, transparent), 0 0 0 5.5px ${style.box}`
      : 'none';
    css.borderRadius = '0';
    css.background = 'none';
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
    css.visibility = 'visible';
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
  }

  function startFixed(rec, item) {
    const x = Math.max(0, (state.width - item.w) / 2);
    rec.node.style.transform = `translate3d(${x}px, ${item.top}px, 0)`;
    rec.anim = null;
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
    if (rebuild) {
      for (const rec of live.values()) release(rec.node);
      live.clear();
      rebuild = false;
    }
    frameSeq += 1;
    let count = 0;
    for (const item of items) if (sync(item, now)) count += 1;
    for (const item of fixed) if (sync(item, now)) count += 1;
    for (const [id, rec] of live) {
      if (rec.seen === frameSeq) continue;
      rec.anim?.cancel();
      release(rec.node);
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
    rebuild = true;
  }

  function clear() {
    for (const rec of live.values()) {
      rec.anim?.cancel();
      release(rec.node);
    }
    live.clear();
    // 池里的节点也扫一遍：上一轮若有动画在归还后才落地，会留在隐藏节点上。
    for (const node of pool) {
      if (node.getAnimations) for (const anim of node.getAnimations()) anim.cancel();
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
