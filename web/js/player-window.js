// 多路画面的独立播放窗口：按窗口 label 取后端参数，只负责这一路的播放与重连。
import { api } from './data/api/index.js';
import { applyTheme } from './data/store/index.js';
import { applyPlatformFlags } from './core/platform.js';
import { initLayout } from './core/layout.js';
import { installLogForwarding } from './core/log.js';
import { initTitlebar } from './ui/titlebar.js';
import { icon } from './ui/icons.js';
import { flvBufferOptions, hlsBufferOptions } from './player/buffer.js';
import { supportsHevc } from './player/codec.js';
import { attachVolumeBoost } from './player/volume-boost.js';

const RETRY_DELAYS = [600, 1200, 2500];
const MAX_RETRIES = 3;

export async function startPlayerWindow() {
  installLogForwarding();
  applyPlatformFlags();
  initLayout();
  applyTheme();
  initTitlebar();
  document.addEventListener('contextmenu', (event) => event.preventDefault());

  const label = String(window.__TAURI__?.window?.getCurrentWindow?.()?.label || '');
  const info = await api.playerWindowInfo(label);

  document.getElementById('app')?.remove();
  const page = document.createElement('section');
  page.className = 'window-player';
  page.innerHTML = `
    <video class="window-player-video" id="window-player-video" playsinline autoplay></video>
    <div class="window-player-status" id="window-player-status">
      <span class="big-spinner" id="window-player-spinner"></span>
      <span id="window-player-status-text">正在连接画面…</span>
    </div>
    <div class="window-player-bar">
      <span class="window-player-title" id="window-player-title"></span>
      <div class="window-player-actions">
        <button class="window-player-btn" id="window-player-reload" type="button" title="重新连接" aria-label="重新连接">${icon('refresh', 18)}</button>
        <button class="window-player-btn" id="window-player-mute" type="button" title="静音" aria-label="静音">${icon('volume', 18)}</button>
        <input class="window-player-volume" id="window-player-volume" type="range" min="0" max="100" step="1" value="80" aria-label="音量" />
      </div>
    </div>`;
  document.body.appendChild(page);
  document.body.classList.add('is-player-window');

  const video = page.querySelector('#window-player-video');
  const statusBox = page.querySelector('#window-player-status');
  const statusText = page.querySelector('#window-player-status-text');
  const spinner = page.querySelector('#window-player-spinner');
  const titleEl = page.querySelector('#window-player-title');
  const reloadButton = page.querySelector('#window-player-reload');
  const muteButton = page.querySelector('#window-player-mute');
  const volumeInput = page.querySelector('#window-player-volume');

  titleEl.textContent = info.title || '多路画面';
  document.title = info.title || 'Starveil';
  volumeInput.value = '80';
  video.volume = 0.8;
  attachVolumeBoost(video);

  const session = {
    lines: [],
    lineIndex: 0,
    player: null,
    protocol: '',
    retries: 0,
    retryTimer: 0,
    destroyed: false,
  };

  function showStatus(text, busy = true) {
    statusBox.classList.remove('is-hidden');
    statusBox.classList.toggle('is-error', !busy);
    spinner.classList.toggle('is-hidden', !busy);
    statusText.textContent = text;
  }

  function hideStatus() {
    statusBox.classList.add('is-hidden');
  }

  function paintMute() {
    const muted = video.muted || video.volume <= 0;
    muteButton.innerHTML = icon(muted ? 'mute' : 'volume', 18);
    const tip = muted ? '取消静音' : '静音';
    muteButton.title = tip;
    muteButton.setAttribute('aria-label', tip);
  }

  function destroyPlayer() {
    if (!session.player) {
      session.protocol = '';
      return;
    }
    try {
      if (session.protocol === 'hls' || session.protocol === 'native-hls') {
        session.player.destroy?.();
      } else {
        session.player.pause?.();
        session.player.unload?.();
        session.player.detachMediaElement?.();
        session.player.destroy?.();
      }
    } catch {
      /* 销毁失败不影响重建 */
    }
    session.player = null;
    session.protocol = '';
  }

  function scheduleRetry(message) {
    if (session.destroyed) return;
    clearTimeout(session.retryTimer);
    session.retryTimer = 0;
    if (session.retries >= MAX_RETRIES) {
      showStatus(`${message}，点右侧刷新按钮重新连接`, false);
      return;
    }
    const delay = RETRY_DELAYS[session.retries] || 2500;
    session.retries += 1;
    showStatus(`${message}，正在重连…`, true);
    session.retryTimer = setTimeout(() => {
      session.retryTimer = 0;
      refresh();
    }, delay);
  }

  function resume() {
    const promise = video.play();
    if (!promise?.catch) return;
    promise.catch(() => {
      if (session.destroyed) return;
      // 自动播放被拒时静音起步，用户可点右下角恢复声音。
      video.muted = true;
      paintMute();
      video.play().catch(() => {});
    });
  }

  function createFlv(line) {
    if (!window.mpegts || !mpegts.isSupported()) {
      throw new Error('当前环境不支持 FLV 播放');
    }
    const player = mpegts.createPlayer(
      { type: 'flv', url: line.url, isLive: true, cors: true },
      {
        enableWorker: true,
        lazyLoad: false,
        ...flvBufferOptions(),
        autoCleanupSourceBuffer: true,
        fixAudioTimestampGap: true,
      }
    );
    player.attachMediaElement(video);
    let errored = false;
    player.on(mpegts.Events.ERROR, (_type, detail) => {
      if (errored) return;
      errored = true;
      console.error('[player-window] mpegts error', _type, detail);
      try {
        player.destroy();
      } catch {
        /* 忽略销毁异常 */
      }
      if (session.player === player) {
        session.player = null;
        session.protocol = '';
      }
      scheduleRetry('画面断开了');
    });
    player.on(mpegts.Events.LOADING_COMPLETE, () => {
      if (!session.destroyed && video.paused) scheduleRetry('直播流已结束');
    });
    player.load();
    session.player = player;
    session.protocol = 'flv';
    resume();
  }

  function createHls(line) {
    const Hls = window.Hls;
    if (Hls && Hls.isSupported()) {
      const hls = new Hls({
        ...hlsBufferOptions(),
        backBufferLength: 30,
        manifestLoadingTimeOut: 8000,
        fragLoadingTimeOut: 20000,
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data?.fatal) return;
        console.error('[player-window] hls error', data.type, data.details);
        hls.destroy();
        session.player = null;
        session.protocol = '';
        scheduleRetry('画面断开了');
      });
      hls.loadSource(line.url);
      hls.attachMedia(video);
      session.player = hls;
      session.protocol = 'hls';
      resume();
      return;
    }
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      session.player = {
        destroy: () => {
          video.removeAttribute('src');
          video.load();
        },
      };
      session.protocol = 'native-hls';
      video.src = line.url;
      resume();
      return;
    }
    throw new Error('当前环境不支持 HLS 播放');
  }

  function playLine(index) {
    const line = session.lines[index];
    if (!line) {
      scheduleRetry('没有可用的播放地址');
      return;
    }
    session.lineIndex = index;
    destroyPlayer();
    showStatus('正在连接画面…', true);
    try {
      if (line.protocol === 'hls') createHls(line);
      else createFlv(line);
    } catch (error) {
      scheduleRetry(`播放失败：${error?.message || error}`);
    }
  }

  function toLines(payload) {
    const lines = [];
    for (const url of payload.urls || []) lines.push({ url, protocol: 'flv' });
    for (const url of payload.hls_urls || []) lines.push({ url, protocol: 'hls' });
    return lines;
  }

  async function refresh() {
    if (session.destroyed) return;
    clearTimeout(session.retryTimer);
    session.retryTimer = 0;
    showStatus('正在连接画面…', true);
    try {
      const payload = await api.play(info.key, info.quality, {
        streamIndex: info.stream,
        hevc: supportsHevc(),
      });
      if (session.destroyed) return;
      const lines = toLines(payload);
      if (!lines.length) {
        scheduleRetry('这一路没有可用的播放地址');
        return;
      }
      session.lines = lines;
      playLine(0);
    } catch (error) {
      if (session.destroyed) return;
      scheduleRetry(`获取地址失败：${error}`);
    }
  }

  video.addEventListener('playing', () => {
    session.retries = 0;
    hideStatus();
  });
  muteButton.addEventListener('click', () => {
    video.muted = !video.muted;
    if (!video.muted && video.volume <= 0) video.volume = 0.6;
    paintMute();
  });
  volumeInput.addEventListener('input', () => {
    const value = Number(volumeInput.value) / 100;
    video.volume = value;
    if (value > 0) video.muted = false;
    paintMute();
  });
  reloadButton.addEventListener('click', () => {
    session.retries = 0;
    refresh();
  });
  window.addEventListener('pagehide', () => {
    session.destroyed = true;
    clearTimeout(session.retryTimer);
    destroyPlayer();
  });

  paintMute();
  refresh();
}
