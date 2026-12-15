// 导航条的下划线：以导航条为坐标系，可跨过固定在左侧的页签。
import { debounce } from '../../core/debounce.js';
import { textSpanOf } from '../components/index.js';

/// 顶栏与直播间聊天栏共用，place 定位、slide 按进度插值、refresh 重新测量。
export function createNavUnderline(bar) {
  const underline = bar?.querySelector('.tab-underline');
  if (!underline) return null;
  let ready = false;
  let sliding = false;
  let needsRefresh = false;
  // 一次滑动过程中两端页签位置不变，只在第一帧量一次，后面按进度插值。
  let slideFrom = null;
  let slideTo = null;
  let slideFromBox = null;
  let slideToBox = null;

  const boxOf = (tab, base) => {
    const tabBox = tab.getBoundingClientRect();
    const text = textSpanOf(tab);
    return {
      left: tabBox.left - base.left + (text ? text.left : 0),
      width: text ? text.width : tabBox.width,
    };
  };

  /// ms 省略时用 CSS 里的滑动时长，0 表示立即定位。
  function apply(left, width, ms) {
    underline.style.transition = ms === 0 ? 'none' : ms ? `transform ${ms}ms var(--ease), width ${ms}ms var(--ease)` : '';
    underline.style.width = `${Math.max(0, width)}px`;
    underline.style.transform = `translateX(${left}px)`;
  }

  /// 当前选中的页签：跳过隐藏的（离开分类页后书签仍带 active）与尚未完成布局的。
  function currentTab() {
    for (const tab of bar.querySelectorAll('.nav-tab.active')) {
      if (tab.hidden) continue;
      if (!tab.getBoundingClientRect().width) continue;
      return tab;
    }
    return null;
  }

  function place(tab, ms) {
    slideFrom = null;
    slideTo = null;
    slideFromBox = null;
    slideToBox = null;
    // 导航条还没进布局（切页瞬间 display: none）：保持原样，等尺寸恢复后重新定位。
    const base = bar.getBoundingClientRect();
    if (!base.width) return;
    if (!tab) {
      apply(0, 0, 0);
      return;
    }
    const box = boxOf(tab, base);
    // 页签宽度为 0 说明它还不可见，这时候写下去只会把色条清成 0 宽。
    if (!box.width) return;
    needsRefresh = false;
    if (!ready) {
      apply(box.left, box.width, 0);
      // 首帧直接定位，别让色条从最左边滑进第一个标签。
      void underline.offsetWidth;
      underline.style.transition = '';
      ready = true;
      return;
    }
    apply(box.left, box.width, ms);
  }

  function slide(progress, from, to, ms) {
    if (!from || !to) return;
    sliding = true;
    if (from !== slideFrom || to !== slideTo || !slideFromBox || !slideToBox) {
      const base = bar.getBoundingClientRect();
      if (!base.width) return;
      slideFrom = from;
      slideTo = to;
      slideFromBox = boxOf(from, base);
      slideToBox = boxOf(to, base);
    }
    const a = slideFromBox;
    const b = slideToBox;
    apply(a.left + (b.left - a.left) * progress, a.width + (b.width - a.width) * progress, ms);
  }

  function release() {
    sliding = false;
    slideFrom = null;
    slideTo = null;
    slideFromBox = null;
    slideToBox = null;
    underline.style.transition = '';
    // 滑动途中被切页打断时，尺寸变化攒下的重新测量在这里补上。
    if (needsRefresh) refresh();
  }

  /// 只交还滑动标记，保留正在进行的过渡；用于落定动画自己接管位置。
  function stop() {
    sliding = false;
  }

  function refresh() {
    if (sliding) {
      needsRefresh = true;
      return;
    }
    place(currentTab());
  }

  // 横向滚动时每帧可能触发多次，合成到一次测量里。
  let scrollHandle = 0;
  const onScroll = () => {
    if (scrollHandle) return;
    scrollHandle = requestAnimationFrame(() => {
      scrollHandle = 0;
      refresh();
    });
  };
  const relayout = debounce(refresh, 80);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(relayout) : null;
  observer?.observe(bar);
  bar.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', relayout);

  return {
    place,
    slide,
    release,
    stop,
    refresh,
    destroy() {
      relayout.cancel();
      if (scrollHandle) cancelAnimationFrame(scrollHandle);
      scrollHandle = 0;
      observer?.disconnect();
      bar.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', relayout);
    },
  };
}
