// 同屏小窗：位置与尺寸计算、拖动、点按换主次。

export function registerDualPip(S) {
  function pipBox() {
    const rect = S.stage.getBoundingClientRect();
    // 26% 宽在小窗口下会太窄，150px 兜底；上限 45%，别把主画面挡死。
    const width = Math.round(Math.min(Math.max(rect.width * 0.26, 150), rect.width * 0.45));
    const height = Math.round((width * 9) / 16);
    const maxX = Math.max(0, rect.width - width);
    const maxY = Math.max(0, rect.height - height);
    const x = S.session.dualPip.x == null
      ? Math.max(0, maxX - 12)
      : Math.min(Math.max(0, S.session.dualPip.x * rect.width), maxX);
    const y = S.session.dualPip.y == null
      ? Math.max(0, maxY - 12)
      : Math.min(Math.max(0, S.session.dualPip.y * rect.height), maxY);
    return { rect, width, height, x, y, maxX, maxY };
  }
  function positionDualPip() {
    if (!S.dual.state.open || !S.session.dualPip.on) return;
    const el = S.session.dualFlip ? S.videoB : S.video;
    const box = pipBox();
    el.style.width = `${box.width}px`;
    el.style.height = `${box.height}px`;
    el.style.left = `${box.x}px`;
    el.style.top = `${box.y}px`;
    placePipClose(box.x, box.y, box.width);
  }
  function placePipClose(x, y, width) {
    const close = S.$('pip-close');
    if (!close) return;
    close.style.left = `${x + width - 30}px`;
    close.style.top = `${y + 6}px`;
  }
  function clearPipStyle() {
    for (const el of [S.video, S.videoB]) {
      el.style.width = '';
      el.style.height = '';
      el.style.left = '';
      el.style.top = '';
    }
  }
  function toggleDualFlip() {
    if (!S.dual.state.open) return;
    S.session.dualFlip = !S.session.dualFlip;
    S.applyDualLayout();
    S.renderDualPanel();
  }
  function bindPipDrag(el) {
    let drag = null;
    let tapTimer = 0;
    let lastTapAt = 0;
    el.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      if (!S.dual.state.open || !S.session.dualPip.on) return;
      // 只有当前小窗那一方可拖；主画面上的拖动留给控制条唤醒。
      if (el !== (S.session.dualFlip ? S.videoB : S.video)) return;
      const box = pipBox();
      drag = {
        id: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        left: box.x,
        top: box.y,
        box,
        moved: false,
      };
      el.classList.add('is-dragging');
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        /* 忽略 */
      }
      event.preventDefault();
    });
    el.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      const x = Math.min(Math.max(0, drag.left + dx), drag.box.maxX);
      const y = Math.min(Math.max(0, drag.top + dy), drag.box.maxY);
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      placePipClose(x, y, drag.box.width);
    });
    const finish = (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const moved = drag.moved;
      const box = drag.box;
      drag = null;
      el.classList.remove('is-dragging');
      try {
        el.releasePointerCapture(event.pointerId);
      } catch {
        /* 忽略 */
      }
      if (!moved) {
        const now = performance.now();
        if (now - lastTapAt < 320) {
          // 第二击：撤掉待定的互换，切全屏。
          lastTapAt = 0;
          clearTimeout(tapTimer);
          tapTimer = 0;
          S.toggleFullscreen();
          return;
        }
        lastTapAt = now;
        clearTimeout(tapTimer);
        tapTimer = setTimeout(() => {
          tapTimer = 0;
          toggleDualFlip();
        }, 240);
        return;
      }
      S.session.dualPip.x = (parseFloat(el.style.left) || 0) / (box.rect.width || 1);
      S.session.dualPip.y = (parseFloat(el.style.top) || 0) / (box.rect.height || 1);
    };
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', () => {
      if (!drag) return;
      drag = null;
      el.classList.remove('is-dragging');
    });
  }

  Object.assign(S, { pipBox, positionDualPip, placePipClose, clearPipStyle, toggleDualFlip, bindPipDrag });
}
