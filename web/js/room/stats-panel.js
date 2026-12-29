// 播放统计弹窗与弹幕性能浮层。
import { icon } from '../ui/icons.js';
import { escapeHtml, openModal, showToast } from '../ui/components/index.js';

/// 弹幕渲染后端的显示名；后端上报的是短标识。
const BACKEND_LABELS = { dom: 'DOM 合成', webgpu: 'WebGPU', '2d': 'Canvas 2D' };

/// mpegts 的编码标识（avc1.* / hvc1.* / mp4a.*）翻成可读名称，认不出保留原串。
function videoCodecLabel(raw) {
  if (!raw) return '';
  const value = String(raw);
  const lower = value.toLowerCase();
  if (lower === 'bytevc1' || lower.startsWith('hvc1') || lower.startsWith('hev1') || lower.includes('hevc') || lower.includes('h265')) {
    return 'H.265（HEVC）';
  }
  if (lower === 'h264' || lower.startsWith('avc1') || lower.includes('avc')) return 'H.264（AVC）';
  if (lower.startsWith('av01') || lower.includes('av1')) return 'AV1';
  return value;
}

function audioCodecLabel(raw) {
  if (!raw) return '';
  const value = String(raw);
  const lower = value.toLowerCase();
  if (lower.includes('mp4a.40.5')) return 'AAC（HE-AAC）';
  if (lower.includes('mp4a') || lower.includes('aac')) return 'AAC';
  if (lower.startsWith('opus')) return 'Opus';
  if (lower.includes('mp3')) return 'MP3';
  if (lower.includes('flac')) return 'FLAC';
  if (lower.includes('ac-3') || lower.includes('ec-3')) return 'AC-3 / E-AC-3';
  return value;
}

/// 当前编码：FLV 取 mpegts.mediaInfo，HLS 取 hls.js 当前 level / 音轨的 CODECS；
/// 清单没写 CODECS（抖音 HLS）时退回协议层随线路带来的编码。
function currentCodecs(player, line) {
  if (!player) return { video: line?.codec ? videoCodecLabel(line.codec) : '', audio: '' };
  const info = player.mediaInfo || {};
  let video = info.videoCodec || '';
  let audio = info.audioCodec || '';
  if (!video || !audio) {
    const level = player.levels?.[Math.max(0, Number(player.currentLevel) || 0)];
    const tracks = player.audioTracks?.[Number(player.audioTrack) || 0];
    const list = [level?.attrs?.CODECS, level?.videoCodecSet, tracks?.attrs?.CODECS]
      .filter(Boolean)
      .join(',')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    for (const codec of list) {
      if (/^(avc|hvc|hev|av0?1)/i.test(codec)) video ||= codec;
      else if (/^(mp4a|aac|opus|flac|mp3|ac-3|ec-3)/i.test(codec)) audio ||= codec;
    }
  }
  if (!video && line?.codec) video = line.codec;
  return {
    video: video ? videoCodecLabel(video) : '',
    audio: audio ? audioCodecLabel(audio) : '',
  };
}

export function registerStatsPanels(S) {
  // 弹幕性能浮窗拖动后的位置，重开时沿用。
  let perfPos = null;

  function showPlaybackStats() {
    const body = document.createElement('div');
    body.className = 'stats-body';
    const table = document.createElement('div');
    table.className = 'info-table';
    body.appendChild(table);

    // 帧率只能靠「两次采样之间解码了多少帧」算：mpegts 只给累计帧数。
    let lastFrames = 0;
    let lastAt = 0;
    let fps = 0;

    // hls.js 按分片加载，单次采样常为 0，取最近 5 秒的字节增量换算速率。
    const byteWindow = [];
    // FLV 的 mpegts.speed 是上一秒瞬时值，CDN 突发会让它跳动，取最近 5 秒平均。
    const speedSamples = [];
    let speedSeen = false;

    /// 码率：FLV 取 mpegts 的 speed（KB/s）做 5 秒滑动平均，HLS 取分片字节增量。
    function currentBitrate(speedKb, nowAt) {
      if (speedKb > 0) speedSeen = true;
      if (speedSeen) {
        speedSamples.push(speedKb);
        if (speedSamples.length > 5) speedSamples.shift();
        const average = speedSamples.reduce((sum, value) => sum + value, 0) / speedSamples.length;
        return `${((average * 8) / 1024).toFixed(2)} Mbps`;
      }
      if (!S.session.bytesLoaded) return '—';
      byteWindow.push({ at: nowAt, bytes: S.session.bytesLoaded });
      while (byteWindow.length > 1 && nowAt - byteWindow[0].at > 5000) byteWindow.shift();
      const first = byteWindow[0];
      const span = nowAt - first.at;
      if (span < 1000) return '—';
      const kbps = ((S.session.bytesLoaded - first.bytes) * 1000) / span / 1024;
      return kbps > 0 ? `${((kbps * 8) / 1024).toFixed(2)} Mbps` : '—';
    }

    function paint() {
      const quality = S.session.qualities[S.session.qualityIndex] || '未知';
      const lines = S.session.lines.length ? `线路 ${S.session.lineIndex + 1} / 共 ${S.session.lines.length} 条` : '未取到直播流';
      const resolution = S.video.videoWidth && S.video.videoHeight ? `${S.video.videoWidth} × ${S.video.videoHeight}` : '未知';
      const codecs = currentCodecs(S.session.player, S.session.lines[S.session.lineIndex]);
      const playState = S.video.paused
        ? '已暂停'
        : S.video.readyState >= 3
          ? '播放中'
          : S.video.readyState >= 2
            ? '缓冲中'
            : '等待数据';
      const ahead = S.bufferedAhead();
      const qualityInfo = typeof S.video.getVideoPlaybackQuality === 'function' ? S.video.getVideoPlaybackQuality() : null;
      const decoded = Number(qualityInfo?.totalVideoFrames) || 0;
      const dropped = Number(qualityInfo?.droppedVideoFrames) || 0;
      const intact = decoded > 0 ? `${(((decoded - dropped) / decoded) * 100).toFixed(2)}%` : '—';
      // mpegts 的其余标量统计字段；HLS 没有 statisticsInfo。
      const stats = S.session.player?.statisticsInfo || {};
      const nowAt = performance.now();
      const bitrate = currentBitrate(Number(stats.speed) || 0, nowAt);
      if (lastAt && nowAt > lastAt && decoded > lastFrames) {
        fps = ((decoded - lastFrames) * 1000) / (nowAt - lastAt);
      }
      lastFrames = decoded;
      lastAt = nowAt;
      const frameRate = fps > 0 ? `${fps.toFixed(1)} fps` : '—';
      const extra = Object.entries(stats)
        .filter(
          ([key, value]) =>
            !['playerType', 'decodedFrames', 'droppedFrames', 'speed'].includes(key) &&
            typeof value !== 'object',
        )
        .map(([key, value]) => `<div><span>${escapeHtml(key)}</span><b>${escapeHtml(String(value))}</b></div>`)
        .join('');
      table.innerHTML = `
        <div><span>清晰度</span><b>${escapeHtml(quality)}</b></div>
        <div><span>线路</span><b>${escapeHtml(lines)}</b></div>
        <div><span>分辨率</span><b>${escapeHtml(resolution)}</b></div>
        <div><span>视频编码</span><b>${escapeHtml(codecs.video || '—')}</b></div>
        <div><span>音频编码</span><b>${escapeHtml(codecs.audio || '—')}</b></div>
        <div><span>码率（近 5 秒）</span><b>${escapeHtml(bitrate)}</b></div>
        <div><span>帧率</span><b>${escapeHtml(frameRate)}</b></div>
        <div><span>播放状态</span><b>${escapeHtml(playState)}</b></div>
        <div><span>缓冲</span><b>${ahead.toFixed(1)} 秒</b></div>
        <div><span>已解码帧</span><b>${decoded}</b></div>
        <div><span>丢帧</span><b>${dropped}（完好率 ${intact}）</b></div>
        ${extra}`;
    }

    paint();
    clearInterval(S.session.statsTimer);
    S.session.statsTimer = setInterval(() => {
      if (S.session.destroyed) {
        clearInterval(S.session.statsTimer);
        S.session.statsTimer = 0;
        return;
      }
      paint();
    }, 1000);

    openModal({
      title: '播放统计',
      subtitle: '每秒刷新',
      width: 460,
      body,
      actions: [{ label: '关闭', kind: 'primary' }],
      onClose: () => {
        clearInterval(S.session.statsTimer);
        S.session.statsTimer = 0;
      },
    });
  }
  /// 弹幕性能：流畅度由出帧达成率与帧时钟钳制判定，拥塞程度（延迟、丢弃）分开判级；
  /// 跨线程投递节拍类指标只作参考，不参与判级。
  function showDanmakuStats() {
    if (!S.danmaku) {
      showToast('弹幕还没有初始化', 'info');
      return;
    }
    closeDanmakuStats();
    const panel = document.createElement('div');
    panel.className = 'perf-float';
    panel.innerHTML = `
      <div class="perf-float-head">
        <span>${icon('perf', 15)}弹幕性能</span>
        <button class="icon-btn xs perf-float-close" aria-label="关闭">${icon('close', 16)}</button>
      </div>
      <div class="info-table"></div>`;
    const table = panel.querySelector('.info-table');
    S.session.danmakuStatsPanel = panel;

    function paint() {
      const stats = S.danmaku.sampleStats();
      const backend = BACKEND_LABELS[stats.backend] || '未知';
      const canvas = stats.canvasWidth
        ? `${stats.canvasWidth} × ${stats.canvasHeight}（像素比 ${stats.dpr}）`
        : '—';
      const video = stats.videoWidth ? `${stats.videoWidth} × ${stats.videoHeight}` : '未知';
      const videoDrop = stats.videoFrames ? `${stats.videoDropped} / ${stats.videoFrames}` : '—';
      const hasDanmaku = (stats.active || 0) > 0;
      const drawFps = stats.drawFps || 0;
      const rafFps = stats.rafFps || 0;
      const fpsLimit = stats.fpsLimit || 0;
      // 出帧节拍测的是渲染线程相邻两帧的墙钟间隔，含跨线程投递抖动，
      // 与弹幕是否匀速无必然关系，只作参考。
      const submitJitter = stats.submitJitter;
      const spikes = stats.submitSpikes;
      const presentJitter = stats.presentJitter;
      const mainLagP95 = stats.mainLagP95;
      const latency = stats.latency || {};
      const p50 = Math.round(latency.p50 || 0);
      const p95 = Math.round(latency.p95 || 0);
      const samples = latency.samples || 0;
      const windowSec = Math.round((stats.congestionWindowMs || 5000) / 1000);
      const dropRate = (stats.dropRate || 0) * 100;
      // 目标出帧率：限帧时按设定值，跟随屏幕时按 rAF 刷新率。达成率 1 表示满帧。
      const expectedFps = fpsLimit >= 10 ? fpsLimit : rafFps;
      const capture = expectedFps > 0 ? drawFps / expectedFps : 0;
      // 流畅度只看两项与观感直接相关的量：出帧达成率、帧时钟钳制。
      // 弹幕位置按累计时钟推进，投递节拍抖动不改变位移，抖动类指标全部降为参考。
      const captureLevel = !hasDanmaku || capture >= 0.9 ? 'good' : capture >= 0.7 ? 'warn' : 'bad';
      const clamps = stats.clamp || 0;
      const clampLevel = !hasDanmaku || clamps === 0 ? 'good' : clamps <= 2 ? 'warn' : 'bad';
      const smoothLevels = [captureLevel, clampLevel];
      const smoothOverall = smoothLevels.includes('bad') ? 'bad' : smoothLevels.includes('warn') ? 'warn' : 'good';
      const smoothText = !hasDanmaku ? '无弹幕' : { good: '流畅', warn: '偶有卡顿', bad: '明显卡顿' }[smoothOverall];
      // 排队、延迟、丢弃是「拥塞程度」，与视觉流畅度分开评价；延迟与丢弃都取最近时间窗。
      const latencyLevel = !hasDanmaku || samples === 0 || p95 <= 200 ? 'good' : p95 <= 500 ? 'warn' : 'bad';
      const dropLevel = !hasDanmaku || samples === 0 || dropRate <= 1 ? 'good' : dropRate <= 5 ? 'warn' : 'bad';
      const congestionLevels = [latencyLevel, dropLevel];
      const congestionOverall = congestionLevels.includes('bad') ? 'bad' : congestionLevels.includes('warn') ? 'warn' : 'good';
      const congestionText = !hasDanmaku ? '—' : { good: '顺畅', warn: '偶有迟到', bad: '明显拥塞' }[congestionOverall];
      const fpsText = hasDanmaku ? `${rafFps || '—'} / ${drawFps} fps${fpsLimit >= 10 ? `（限 ${fpsLimit}）` : ''}` : '无弹幕';
      const gpuText = stats.gpuMs == null ? '不支持' : `${stats.gpuMs.toFixed(2)} ms/帧`;
      table.innerHTML = `
        <div><span>流畅度</span><b class="${smoothOverall}">${smoothText}</b></div>
        <div><span>屏幕 / 出帧</span><b class="${captureLevel}">${fpsText}</b></div>
        <div><span>卡顿丢时</span><b class="${clampLevel}">${hasDanmaku ? `每秒丢弃 ${stats.droppedMs || 0} ms · 钳制 ${clamps} 次` : '—'}</b></div>
        <div class="perf-sep"></div>
        <div><span>拥塞程度</span><b class="${congestionOverall}">${congestionText}</b></div>
        <div><span>上屏延迟 p95</span><b class="${latencyLevel}">${hasDanmaku && samples ? `${p95} ms（中位 ${p50}）` : '—'}</b></div>
        <div><span>弹幕丢弃</span><b class="${dropLevel}">${hasDanmaku && samples ? `${dropRate.toFixed(1)}%（近 ${windowSec} 秒）` : '—'}</b></div>
        <div><span>排队</span><b>${stats.queued || 0} 条</b></div>
        <div class="perf-sep"></div>
        <div><span>屏上弹幕</span><b>${stats.active || 0} 条</b></div>
        <div><span>渲染后端</span><b>${escapeHtml(backend)}</b></div>
        <div><span>弹幕画布</span><b>${escapeHtml(canvas)}</b></div>
        <div><span>位图缓存</span><b>${stats.cached || 0} 张</b></div>
        <div><span>渲染线程耗时</span><b>${stats.tick || 0} ms/帧</b></div>
        <div><span>GPU 合成耗时</span><b>${escapeHtml(gpuText)}</b></div>
        <div><span>提交抖动（参考）</span><b>${hasDanmaku && submitJitter != null ? `${submitJitter.toFixed(1)}%` : '—'}</b></div>
        <div><span>间隔超标（参考）</span><b>${hasDanmaku && spikes != null ? `${spikes.toFixed(1)}%（> 中位 1.5 倍）` : '—'}</b></div>
        <div><span>呈现抖动（参考）</span><b>${hasDanmaku && presentJitter != null ? `${presentJitter.toFixed(1)}% · vsync ${rafFps || '—'}` : '—'}</b></div>
        <div><span>主线程延迟（参考）</span><b>${hasDanmaku && mainLagP95 != null ? `p95 ${mainLagP95} ms` : '—'}</b></div>
        <div><span>视频画面</span><b>${escapeHtml(video)} · 丢帧 ${videoDrop}</b></div>`;
    }

    paint();
    document.body.appendChild(panel);
    place(perfPos ? perfPos.left : window.innerWidth - panel.offsetWidth - 24, perfPos ? perfPos.top : 84);
    bindPerfDrag(panel);
    panel.querySelector('.perf-float-close').addEventListener('click', closeDanmakuStats);

    S.session.danmakuStatsTimer = setInterval(() => {
      if (S.session.destroyed) {
        closeDanmakuStats();
        return;
      }
      paint();
    }, 1000);
  }
  function closeDanmakuStats() {
    clearInterval(S.session.danmakuStatsTimer);
    S.session.danmakuStatsTimer = 0;
    S.session.danmakuStatsPanel?.remove();
    S.session.danmakuStatsPanel = null;
  }
  /// 浮窗位置夹在视口内，窗口缩放后重新打开也不会露到屏幕外。
  function place(left, top) {
    const panel = S.session.danmakuStatsPanel;
    if (!panel) return;
    const maxLeft = Math.max(8, window.innerWidth - panel.offsetWidth - 8);
    const maxTop = Math.max(8, window.innerHeight - panel.offsetHeight - 8);
    perfPos = {
      left: Math.min(Math.max(8, left), maxLeft),
      top: Math.min(Math.max(8, top), maxTop),
    };
    panel.style.left = `${perfPos.left}px`;
    panel.style.top = `${perfPos.top}px`;
  }
  function bindPerfDrag(panel) {
    const head = panel.querySelector('.perf-float-head');
    head.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('button')) return;
      event.preventDefault();
      const rect = panel.getBoundingClientRect();
      const offsetX = event.clientX - rect.left;
      const offsetY = event.clientY - rect.top;
      head.classList.add('dragging');
      head.setPointerCapture(event.pointerId);
      const move = (moveEvent) => place(moveEvent.clientX - offsetX, moveEvent.clientY - offsetY);
      const stop = () => {
        head.classList.remove('dragging');
        head.removeEventListener('pointermove', move);
        head.removeEventListener('pointerup', stop);
        head.removeEventListener('pointercancel', stop);
      };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', stop);
      head.addEventListener('pointercancel', stop);
    });
  }
  Object.assign(S, { showPlaybackStats, showDanmakuStats, closeDanmakuStats });
}
