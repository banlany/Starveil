// 同屏面板：B 地址输入、时间偏移与音量表单，以及打开与提交行为。
import { PLATFORM_META } from '../../ui/icons.js';
import { createStepper } from '../../ui/controls/index.js';
import { buttonHtml, escapeHtml, openModal, showToast } from '../../ui/components/index.js';

export function registerDualPanelView(S) {
  function openDualPanel() {
    if (S.dualPanelBody) return;
    const body = document.createElement('div');
    body.className = 'dual-panel';
    S.dualPanelBody = body;
    openModal({
      title: '同屏播放',
      subtitle: '同屏房间出画面，本房出声音和小窗',
      width: 470,
      body,
      onClose: () => {
        S.dualPanelBody = null;
      },
    });
    renderDualPanel();
  }
  function dualTip() {
    const current = S.dual.state;
    if (current.error) return current.error;
    if (current.loading) return '正在载入同屏房间…';
    if (current.open) {
      const name = PLATFORM_META[current.platform]?.name || '外部流';
      return `画面来自「${current.title || 'B'}」 · ${name}`;
    }
    return '填直播间链接、房间号，或者直接粘 .flv / .m3u8 地址。没载入成功不会改动当前直播间。';
  }
  function renderDualPanel() {
    const body = S.dualPanelBody;
    if (!body) return;
    const current = S.dual.state;
    const source = S.session.danmakuSource;
    const canUseB = Boolean(current.key && current.detail?.live);
    const offset = (Number(S.session.dualOffset) || 0).toFixed(1);
    // 滑块显示静音前的幅度；静音只体现在图标上，不再单列静音按钮。
    const volA = Math.round(S.volumeLevel() * 100);
    const volB = Math.round((S.videoB.muted ? 0 : S.videoB.volume) * 100);
    const pipOn = S.session.dualPip.on;
    body.innerHTML = `
      <div class="dual-block">
        <div class="dual-input-row">
          <input class="dual-input" id="dual-input" placeholder="直播间链接、房间号或流地址"
            value="${escapeHtml(S.session.dualInput || '')}" />
          ${buttonHtml({ label: current.open ? '切换' : '载入', variant: 'primary', small: true, id: 'dual-load', disabled: current.loading })}
        </div>
        <p class="dual-tip${current.error ? ' is-error' : ''}">${escapeHtml(dualTip())}</p>
      </div>
      <div class="dual-block">
        <span class="dual-row-label">声音</span>
        <div class="dual-volumes">
          <div class="dual-volume">
            <span class="dual-vol-tag">本房</span>
            <input type="range" class="dual-range" id="dual-vol-a" min="0" max="100" step="1"
              value="${volA}" aria-label="本房的音量" />
            <span class="dual-vol-num" id="dual-vol-a-num">${volA}</span>
          </div>
          <div class="dual-volume">
            <span class="dual-vol-tag">同屏</span>
            <input type="range" class="dual-range" id="dual-vol-b" min="0" max="100" step="1"
              value="${volB}" aria-label="同屏房间的音量"${current.open ? '' : ' disabled'} />
            <span class="dual-vol-num" id="dual-vol-b-num">${current.open ? volB : '—'}</span>
          </div>
        </div>
        <span class="dual-row-hint">「本房」就是底部控制条的音量，「同屏」单独调节</span>
      </div>
      <div class="dual-row">
        <span class="dual-row-label">本房小窗</span>
        <div class="dual-choices">
          <button class="dual-choice" data-pip="on" aria-pressed="${pipOn}"${current.open ? '' : ' disabled'}>开启</button>
          <button class="dual-choice" data-pip="off" aria-pressed="${!pipOn}"${current.open ? '' : ' disabled'}>关闭</button>
        </div>
        <span class="dual-row-hint">${
          current.open
            ? (S.session.dualFlip ? '本房在主画面，同屏房间在小窗' : '拖动可移动，点一下和主画面互换')
            : '载入同屏房间后可用'
        }</span>
      </div>
      <div class="dual-row">
        <span class="dual-row-label">弹幕</span>
        <div class="dual-choices">
          <button class="dual-choice" data-source="a" aria-pressed="${source === 'a'}">只看本房</button>
          <button class="dual-choice" data-source="b" aria-pressed="${source === 'b'}"${canUseB ? '' : ' disabled'}>只看同屏</button>
        </div>
        <span class="dual-row-hint">${canUseB ? '同一时刻只连一路，切换会重连' : '同屏房间没有可用的弹幕'}</span>
      </div>
      <div class="dual-block">
        <span class="dual-row-label">时间偏移</span>
        <div id="dual-offset-slot"></div>
        <div class="dual-row">
          ${buttonHtml({ label: '应用', small: true, id: 'dual-apply', disabled: !current.open })}
          <span class="dual-row-hint">正数让同屏变慢，负数让本房变慢；只能调到已缓冲的范围内，最多 ${S.DUAL_OFFSET_MAX} 秒</span>
        </div>
      </div>
      ${current.open ? buttonHtml({ label: '关闭同屏，恢复本房画面', className: 'dual-close', id: 'dual-close' }) : ''}`;
    // 时间偏移与「延迟播放」共用步进输入。
    const offsetField = createStepper({
      value: offset,
      min: -S.DUAL_OFFSET_MAX,
      max: S.DUAL_OFFSET_MAX,
      steps: [-1, -0.1, 0.1, 1],
      precision: 1,
      unit: '秒',
      label: '时间偏移秒数',
      onSubmit: () => S.applyDualOffset(offsetField.value()),
    });
    S.dualOffsetField = offsetField;
    body.querySelector('#dual-offset-slot').replaceWith(offsetField.el);
    bindDualPanel();
  }
  function bindDualPanel() {
    const body = S.dualPanelBody;
    if (!body) return;
    const input = body.querySelector('#dual-input');
    input?.addEventListener('input', () => {
      S.session.dualInput = input.value;
    });
    input?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      loadDual();
    });
    body.querySelector('#dual-load')?.addEventListener('click', loadDual);
    // 音量滑块：A 走 setVolume，B 走 dual.setVolume。
    const volA = body.querySelector('#dual-vol-a');
    volA?.addEventListener('input', () => {
      const value = Number(volA.value) / 100;
      S.setVolume(value);
      const num = body.querySelector('#dual-vol-a-num');
      if (num) num.textContent = String(Math.round(value * 100));
    });
    const volB = body.querySelector('#dual-vol-b');
    volB?.addEventListener('input', () => {
      const value = Number(volB.value) / 100;
      S.session.dualVolumeB = value;
      S.dual.setVolume(value);
      const num = body.querySelector('#dual-vol-b-num');
      if (num) num.textContent = String(Math.round(value * 100));
      // B 拖到 0 之后小窗还亮着会很奇怪，不用管画面，声音关掉就行。
    });
    for (const button of body.querySelectorAll('.dual-choice[data-pip]')) {
      button.addEventListener('click', () => S.setDualPip(button.dataset.pip === 'on'));
    }
    for (const button of body.querySelectorAll('.dual-choice[data-source]')) {
      button.addEventListener('click', () => S.switchDanmakuSource(button.dataset.source));
    }
    // 时间偏移：步进按钮 + 输入框，和「延迟播放」同一套控件。
    body.querySelector('#dual-apply')?.addEventListener('click', () => S.applyDualOffset(S.dualOffsetField.value()));
    body.querySelector('#dual-close')?.addEventListener('click', S.closeDual);
  }
  async function loadDual() {
    const value = String(S.session.dualInput || '').trim();
    if (!value) {
      showToast('先填写 B 的链接或地址');
      return;
    }
    try {
      await S.dual.open(value, { currentPlatform: S.session.platform, muted: S.session.dualVolumeB <= 0 });
      if (S.session.destroyed) return;
      if (!S.dual.state.open) {
        renderDualPanel();
        return;
      }
      // 默认 B 铺满、A 缩成小窗。小窗要 A 的画面，先把「只播放音频」关掉。
      S.session.dualFlip = false;
      S.session.dualPip.on = true;
      S.ensureAHasVideo();
      S.applyDualLayout();
      // B 用自己那份音量，不跟随 A：两路同时出声时必须能分别调。
      S.dual.setVolume(S.session.dualVolumeB);
      S.session.dualOffset = 0;
      S.session.dualDelayA = 0;
      S.session.dualDelayB = 0;
      S.syncAudioOnly();
      renderDualPanel();
      // 弹幕正连在 B 上时换了房间，重新连到新的 key。
      if (S.session.danmakuSource === 'b') await S.switchDanmakuSource('b', { force: true });
    } catch (error) {
      showToast(`载入 B 失败：${error}`, 'error');
      renderDualPanel();
    }
  }

  Object.assign(S, { openDualPanel, dualTip, renderDualPanel, bindDualPanel, loadDual });
}
