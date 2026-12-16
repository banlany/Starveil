// 延迟播放、只播放音频与立即同步。
import { api } from '../data/api/index.js';
import { createSegGroup, createStepper } from '../ui/controls/index.js';
import { icon } from '../ui/icons.js';
import { seekInBuffer } from '../player/dual-player.js';
import { state } from '../data/store/index.js';
import { buttonHtml, openModal, showToast } from '../ui/components/index.js';

export function registerDelay(S) {
  const DELAY_QUICK = [3, 5, 10, 20];
  function syncToLiveEdge() {
    if (!S.session.playerReady) {
      showToast('还没有开始播放', 'info', 2000);
      return;
    }
    if (Number(S.session.delaySec) > 0) {
      showToast('正在延迟播放，先关掉延迟再同步', 'info', 2400);
      return;
    }
    const ahead = bufferedAhead();
    if (ahead <= S.SYNC_TARGET + 0.2) {
      showToast(`已经在直播进度上，落后约 ${ahead.toFixed(1)} 秒`, 'info', 2000);
      return;
    }
    const target = bufferedEnd() - S.SYNC_TARGET;
    if (!(target > S.video.currentTime)) {
      showToast('当前线路缓冲不足，暂时无法前跳', 'info', 2400);
      return;
    }
    S.video.currentTime = target;
    S.playNow();
    showToast(`已同步到直播，落后约 ${S.SYNC_TARGET} 秒`, 'info', 2000);
  }
  function setAudioOnlyByUser(on) {
    const next = Boolean(on);
    if (S.session.audioOnlyUser === next) return;
    S.session.audioOnlyUser = next;
    syncAudioOnly();
    if (S.dualPanelBody) S.renderDualPanel();
    showToast(next ? '只播放音频，点画面上的标记可恢复' : '已恢复画面', 'info', 2000);
  }
  /// 本次进房是否需要视频；切换时换代理分支并重取流。
  function syncAudioOnly() {
    const want = S.session.audioOnlyUser;
    // 开着「只播放音频」时小窗必然是一块黑，直接收掉。
    if (want && S.session.dualPip.on) {
      S.session.dualPip.on = false;
      S.applyDualLayout();
    }
    S.page.classList.toggle('is-audio-only', want && !S.dual.state.open);
    if (S.session.audioOnly === want) return;
    S.session.audioOnly = want;
    // 代理按 token 分两套地址（带视频 / 纯音频），换过去必须重新取一次流。
    if (S.session.key) S.refreshStream();
  }
  function bufferedEnd() {
    const ranges = S.video.buffered;
    return ranges && ranges.length ? ranges.end(ranges.length - 1) : 0;
  }
  function bufferedAhead() {
    const ranges = S.video.buffered;
    if (!ranges || !ranges.length) return 0;
    const start = ranges.start(0);
    const end = ranges.end(ranges.length - 1);
    const now = S.video.currentTime < start ? start : S.video.currentTime;
    return Math.max(0, end - now);
  }
  function stopDelayGate() {
    clearInterval(S.session.delayTimer);
    S.session.delayTimer = 0;
    S.session.delayHolding = false;
  }
  function holdForDelay(target) {
    stopDelayGate();
    S.session.delayHolding = true;
    try {
      S.video.pause();
    } catch {
      /* 停不下来就继续等，下一轮还会再压一次 */
    }
    S.setHint({ spinner: true, text: `正在缓冲 ${target.toFixed(1)} 秒（延迟播放）…` });
    let lastEnd = -1;
    let lastGrow = Date.now();
    S.session.delayTimer = setInterval(() => {
      if (S.session.destroyed || !S.session.playerReady) {
        stopDelayGate();
        return;
      }
      const end = bufferedEnd();
      if (end > lastEnd + 0.01) {
        lastEnd = end;
        lastGrow = Date.now();
      } else if (Date.now() - lastGrow > 12000) {
        // 数据根本不来（断流/下播），别一直挂着「正在缓冲」骗人。
        stopDelayGate();
        S.setHint(null);
        return;
      }
      if (bufferedAhead() + 0.05 < target) return;
      stopDelayGate();
      S.setHint(null);
      S.playNow();
      watchDelay(target);
    }, 200);
  }
  function watchDelay(target) {
    stopDelayGate();
    S.session.delayTimer = setInterval(() => {
      if (S.session.destroyed) {
        stopDelayGate();
        return;
      }
      if (S.video.paused || S.video.ended) return;
      const ahead = bufferedAhead();
      if (ahead > 0.4 && ahead < target * 0.5) holdForDelay(target);
    }, 2000);
  }
  /// 改延迟：变大就压住补缓冲，变小就往前跳一段（直播没有快进，跳掉的就看不到了）。
  function applyDelay(next) {
    const target = Math.max(0, Math.min(S.DELAY_MAX, Math.round((Number(next) || 0) * 10) / 10));
    const previous = Number(S.session.delaySec) || 0;
    S.session.delaySec = target;
    const repaint = () => {
      if (S.delayPanelBody) S.renderDelayPanel();
    };
    if (!S.session.lines.length) {
      showToast(`延迟 ${target.toFixed(1)} 秒，取到流后生效`, 'info', 2200);
      repaint();
      return;
    }
    if (target <= 0) {
      stopDelayGate();
      S.setHint(null);
      // 关掉延迟回到直播位置，直接跳到已缓冲末端。
      const ahead = bufferedAhead();
      if (ahead > 1.2) seekInBuffer(S.video, ahead - 0.8);
      if (S.video.paused) S.playNow();
      showToast('已关闭延迟播放', 'info', 1600);
      repaint();
      return;
    }
    if (target > previous + 0.05) {
      holdForDelay(target);
      showToast(`延迟 ${target.toFixed(1)} 秒`, 'info', 1600);
      repaint();
      return;
    }
    if (target < previous - 0.05) {
      const ahead = bufferedAhead();
      if (ahead > target + 1) seekInBuffer(S.video, ahead - target);
      watchDelay(target);
      showToast(`延迟 ${target.toFixed(1)} 秒`, 'info', 1600);
    }
    repaint();
  }
  function delayLagText() {
    if (!S.session.playerReady || !S.session.lines.length) return '未播放';
    if (S.video.paused || S.video.ended) return '已暂停';
    return `${S.bufferedAhead().toFixed(1)} 秒`;
  }
  function paintDelayLag() {
    const node = S.delayPanelBody?.querySelector('#delay-lag');
    if (!node) return;
    const text = delayLagText();
    if (node.textContent !== text) node.textContent = text;
  }
  function stopDelayPanelTimer() {
    clearInterval(S.delayPanelTimer);
    S.delayPanelTimer = 0;
  }
  function openDelayPanel() {
    if (S.delayPanelBody) return;
    const body = document.createElement('div');
    body.className = 'dual-panel';
    S.delayPanelBody = body;
    openModal({
      title: '延迟播放',
      subtitle: '画面比直播慢一点，换来一段抗抖动缓冲',
      width: 470,
      body,
      onClose: () => {
        stopDelayPanelTimer();
        S.delayPanelBody = null;
      },
    });
    renderDelayPanel();
    stopDelayPanelTimer();
    S.delayPanelTimer = setInterval(paintDelayLag, 500);
  }
  function renderDelayPanel() {
    const body = S.delayPanelBody;
    if (!body) return;
    const current = Math.max(0, Number(S.session.delaySec) || 0);
    const active = current > 0;
    body.innerHTML = `
      <div class="dual-card">
        <div class="dual-card-row">
          <div class="dual-card-head">
            <span class="dual-card-label">当前延迟</span>
            <span class="dual-card-value${active ? ' is-on' : ''}">${active ? `${current.toFixed(1)} 秒` : '未开启'}</span>
          </div>
          <div class="dual-card-head">
            <span class="dual-card-label">实际落后</span>
            <span class="dual-card-meta" id="delay-lag">${delayLagText()}</span>
          </div>
        </div>
        <div class="dual-card-row">
          <div class="dual-card-head">
            <span class="dual-card-label">延迟秒数</span>
            <div class="dual-card-control" id="delay-stepper-slot"></div>
          </div>
        </div>
        <div class="dual-card-row">
          <div class="dual-card-head">
            <span class="dual-card-label">快捷选择</span>
            <div class="dual-card-control" id="delay-quick-slot"></div>
          </div>
        </div>
        <div class="dual-card-foot">
          <span class="dual-card-hint">0 表示不延迟，最大 ${S.DELAY_MAX} 秒</span>
          <div class="dual-card-actions">
            ${buttonHtml({ label: '关闭延迟', small: true, id: 'delay-off', disabled: !active })}
            ${buttonHtml({ label: '应用', variant: 'primary', small: true, id: 'delay-apply' })}
          </div>
        </div>
      </div>
      <div class="pill-note">${icon('info', 16)}<div>调大延迟会先攒够缓冲再开播，画面短暂停住；调小会跳过一段画面。只作用于本直播间，同屏房间不受影响。</div></div>`;
    let offButton = null;
    const field = createStepper({
      value: current,
      min: 0,
      max: S.DELAY_MAX,
      steps: [-1, -0.1, 0.1, 1],
      precision: 1,
      unit: '秒',
      label: '延迟秒数',
      onChange: () => {
        if (offButton) offButton.disabled = !active && field.value() === 0;
      },
      onSubmit: () => applyDelay(field.value()),
    });
    S.delayStepper = field;
    body.querySelector('#delay-stepper-slot')?.replaceWith(field.el);
    const quick = createSegGroup({
      small: true,
      label: '快捷延迟秒数',
      active: DELAY_QUICK.includes(current) ? String(current) : '',
      items: DELAY_QUICK.map((sec) => ({ value: String(sec), label: `${sec} 秒` })),
      onPick: (value) => applyDelay(Number(value)),
    });
    body.querySelector('#delay-quick-slot')?.replaceWith(quick);
    offButton = body.querySelector('#delay-off');
    if (offButton) offButton.disabled = !active && field.value() === 0;
    bindDelayPanel();
  }
  function bindDelayPanel() {
    const body = S.delayPanelBody;
    const field = S.delayStepper;
    if (!body || !field) return;
    body.querySelector('#delay-apply')?.addEventListener('click', () => applyDelay(field.value()));
    body.querySelector('#delay-off')?.addEventListener('click', () => {
      field.set(0);
      applyDelay(0);
    });
  }
  Object.assign(S, { syncToLiveEdge, setAudioOnlyByUser, syncAudioOnly, bufferedEnd, bufferedAhead, stopDelayGate, holdForDelay, watchDelay, applyDelay, openDelayPanel, renderDelayPanel, bindDelayPanel });
}

export function initDelay(S) {

  // ------------------------------------------------------------ 只播放音频
  // api.play 带 audioOnly，代理层（src-tauri/src/flv.rs 的 AudioOnlyFilter）丢弃视频 tag。

  // ------------------------------------------------------------ 延迟播放
  // 靠先攒够 N 秒缓冲再开播实现，代价是起播较慢、画面落后于直播。

  S.DELAY_MAX = 20;
  // 「立即同步」后保留的缓冲秒数：贴着直播但不至于一断流就卡。
  S.SYNC_TARGET = 1;
  // 同屏「时间偏移」的上限（秒），正负都取这个值。
  S.DUAL_OFFSET_MAX = 20;

  S.delayPanelBody = null;
  S.delayStepper = null;
  S.delayPanelTimer = 0;

  // ------------------------------------------------------------ 同屏播放
  // 默认 B 铺满、A 为可拖动小窗，两路各有独立音量；小窗可关闭，只留 B 的画面与 A 的声音。

  S.dualPanelBody = null;
  S.dualOffsetField = null;
  S.lastDualError = '';

}
