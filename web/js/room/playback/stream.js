// 取流与线路：换线、重连、续签、错误落点。
import { api, roomUrl } from '../../data/api/index.js';
import { flvBufferOptions, hlsBufferOptions } from '../../player/buffer.js';
import { supportsHevc } from '../../player/codec.js';
import { state } from '../../data/store/index.js';
import { buttonHtml, showToast } from '../../ui/components/index.js';

export function registerStream(S) {
  function destroyPlayer() {
    // 换线/重连会先把旧播放器拆掉，这里先结算这一段观看时长。
    S.stopWatchClock();
    // 延迟播放的攒缓冲循环随播放器一起停。
    S.stopDelayGate();
    if (S.session.player) {
      try {
        if (S.session.playerProtocol === 'hls') {
          // hls.js 只认 destroy()；mpegts 的 unload/detach 它没有。
          S.session.player.destroy();
        } else {
          S.session.player.pause();
          S.session.player.unload();
          S.session.player.detachMediaElement();
          S.session.player.destroy();
        }
      } catch {
        /* 忽略销毁异常 */
      }
      S.session.player = null;
    } else if (S.session.playerProtocol === 'native-hls') {
      // 原生 HLS（iOS/Safari 路线）没实例可销毁，清掉 src 释放解码器。
      try {
        S.video.removeAttribute('src');
        S.video.load();
      } catch {
        /* 忽略 */
      }
    }
    S.session.playerProtocol = '';
    S.session.playerReady = false;
    S.session.bytesLoaded = 0;
    // 断开期间不再累计已观看时长，重连出画后由 playing 重新计时。
    S.session.playStartedAt = 0;
  }
  function scheduleReconnect() {
    if (S.session.reconnecting) return true;
    if (S.session.errorRetries >= 3) return false;
    S.session.errorRetries += 1;
    S.session.reconnecting = true;
    const attempt = S.session.errorRetries;
    setTimeout(() => {
      if (S.session.destroyed) return;
      S.session.reconnecting = false;
      showToast(attempt === 1 ? '直播流断开，正在重连…' : `正在第 ${attempt} 次重连…`);
      refreshStream();
    }, 700 * attempt);
    return true;
  }
  function startStreamRenew(expiresIn) {
    clearTimeout(S.session.renewTimer);
    S.session.renewTimer = 0;
    if (S.session.platform !== 'douyu') return;
    const lifetime = Number(expiresIn) > 0 ? Number(expiresIn) : S.STREAM_RENEW_FALLBACK_S;
    const delay = Math.max(30, lifetime - S.STREAM_RENEW_LEAD_S) * 1000;
    S.session.renewTimer = setTimeout(async () => {
      S.session.renewTimer = 0;
      if (S.session.destroyed) return;
      let nextExpires = expiresIn;
      try {
        // 续签需带同一个 audioOnly，保持代理条目一致。
        const payload = await api.play(S.session.key, S.session.qualityIndex, {
          audioOnly: S.session.audioOnly,
          forceHttps: state.settings.player.forceHttps,
        });
        if (S.session.destroyed) return;
        const lines = buildLines(payload);
        if (lines.length) {
          S.session.lines = lines;
          S.session.headers = payload.headers || S.session.headers;
          if (S.session.lineIndex >= lines.length) S.session.lineIndex = 0;
        }
        // 新地址的有效期可能和上一份不同（登录后更长），按最新的排下一轮。
        if (Number(payload?.expires_in) > 0) nextExpires = Number(payload.expires_in);
      } catch {
        /* 续签失败不打扰用户：代理那边旧连接还能撑一会儿，下次刷新会再来 */
      }
      // 本轮失败也排下一轮，续签不中断。
      if (!S.session.destroyed) startStreamRenew(nextExpires);
    }, delay);
  }
  function onLineError(detail) {
    if (S.session.destroyed) return;
    console.warn('[room] 线路报错', detail);
    if (state.settings.player.autoSwitchLine && S.session.lineIndex + 1 < S.session.lines.length) {
      showToast('当前线路播放失败，正在切换线路…');
      setTimeout(() => {
        if (!S.session.destroyed) playLine(S.session.lineIndex + 1);
      }, 300);
      return;
    }
    // 线路用尽：斗鱼 CDN 掐连接、地址过期都在这里兜住，不再让用户点重试。
    if (scheduleReconnect()) {
      S.setHint({ spinner: true, text: '直播流断开，正在重新获取地址…' });
      return;
    }
    S.setHint({
      text: `播放失败：${detail || '无法连接视频流'}`,
      actions: `${buttonHtml({ label: '换线', id: 'hint-switch' })}${buttonHtml({ label: '重试', variant: 'primary', id: 'hint-retry' })}`,
    });
    bindHintActions();
  }
  function playHls(url) {
    const Hls = window.Hls;
    const delay = Number(S.session.delaySec) || 0;
    if (Hls && Hls.isSupported()) {
      try {
        const hls = new Hls({
          // 缓冲档位（设置 → 播放缓冲）：窗口大小、起播分片数都在档位表里。
          ...hlsBufferOptions(),
          // 延迟播放：hls.js 直接按秒数决定起播点，不用外面再压一层缓冲。
          ...(delay > 0
            ? { liveSyncDuration: delay + 2, liveMaxLatencyDuration: delay + 12 }
            : {}),
          backBufferLength: 30,
          manifestLoadingTimeOut: 8000,
          fragLoadingTimeOut: 20000,
          // hls.js 内置 FetchLoader + 渐进式流，保留原生缓冲、进度与 ABR。
          // 全链路（m3u8、密钥、分片）用 no-store，桌面与安卓都不写磁盘缓存；
          // 平台要求的 Referer / UA 由协议层给，所有请求动态带上。
          progressive: true,
          fetchSetup: (context, init) => {
            const headers = new Headers(init.headers);
            for (const [name, value] of S.session.headers || []) {
              try {
                headers.append(name, value);
              } catch {
                /* 浏览器禁止设置的请求头保持原样 */
              }
            }
            return new Request(context.url, { ...init, cache: 'no-store', headers });
          },
        });
        hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
          S.session.bytesLoaded += Number(data?.frag?.stats?.loaded) || 0;
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data?.fatal) return;
          console.error('hls error', data.type, data.details);
          hls.destroy();
          S.session.player = null;
          S.session.playerProtocol = '';
          onLineError(data.details);
        });
        hls.loadSource(url);
        hls.attachMedia(S.video);
        S.session.player = hls;
        S.session.playerProtocol = 'hls';
        S.session.playerReady = true;
        resumePlayback(true);
        return;
      } catch (error) {
        S.setHint({ text: `创建 HLS 播放器失败：${error}`, actions: `${buttonHtml({ label: '重试', variant: 'primary', id: 'hint-retry' })}` });
        bindHintActions();
        return;
      }
    }
    if (S.video.canPlayType('application/vnd.apple.mpegurl')) {
      S.session.playerProtocol = 'native-hls';
      S.session.playerReady = true;
      S.video.src = url;
      resumePlayback();
      return;
    }
    S.setHint({
      text: '当前 WebView 既没有 MSE 也不支持原生 HLS，无法播放这条线路',
      actions: `${buttonHtml({ label: '换线', id: 'hint-switch' })}`,
    });
    bindHintActions();
  }
  function resumePlayback(skipDelay = false) {
    if (!skipDelay && Number(S.session.delaySec) > 0) {
      S.holdForDelay(Number(S.session.delaySec));
      return;
    }
    playNow();
  }
  function playNow() {
    const promise = S.video.play();
    if (promise?.catch) promise.catch(() => {
      if (S.session.destroyed) return;
      // 自动播放被拒时先静音再播，图标与音量状态一起落到静音。
      S.setVolume(-S.volumeLevel());
      S.video.play().catch(() => {});
    });
  }
  function playLine(index) {
    const line = S.session.lines[index];
    if (!line) {
      S.setHint({ text: '没有可用的播放地址', actions: `${buttonHtml({ label: '重试', id: 'hint-retry' })}` });
      bindHintActions();
      return;
    }
    S.session.lineIndex = index;
    // 换线路重开一轮尝试，清除「已放弃自动重连」标记。
    S.session.streamDead = false;
    S.setQualityLabel();
    // 换线、重取流不重置弹幕层。
    S.setHint({ spinner: true, text: '正在连接视频流…' });
    destroyPlayer();
    if (line.protocol === 'hls') {
      playHls(line.url);
      return;
    }
    if (!window.mpegts || !mpegts.isSupported()) {
      S.setHint({ text: '当前 WebView 不支持 FLV（MSE）播放' });
      return;
    }
    const source = { type: 'flv', url: line.url, isLive: true, cors: true };
    if (S.session.headers?.length) {
      source.headers = Object.fromEntries(S.session.headers);
      source.withCredentials = false;
    }
    let player;
    try {
      player = mpegts.createPlayer(source, {
        // 解封装（FLV → fMP4）放 Worker；创建失败时库内部回退主线程。
        enableWorker: true,
        lazyLoad: false,
        // 缓冲参数见 player/buffer.js；延迟播放时不追帧。
        ...flvBufferOptions(Number(S.session.delaySec) <= 0),
        autoCleanupSourceBuffer: true,
        fixAudioTimestampGap: true,
      });
      player.attachMediaElement(S.video);
      let errored = false;
      player.on(mpegts.Events.ERROR, (_type, detail) => {
        // 一路流出错时会连发多条错误事件，只认第一条并立刻拆掉实例。
        if (errored) return;
        errored = true;
        console.error('mpegts error', _type, detail);
        try {
          player.destroy();
        } catch {
          /* 忽略销毁异常 */
        }
        if (S.session.player === player) {
          S.session.player = null;
          S.session.playerProtocol = '';
          S.session.playerReady = false;
        }
        onLineError(detail);
      });
      player.on(mpegts.Events.LOADING_COMPLETE, () => {
        if (!S.session.destroyed && S.video.paused) S.setHint({ text: '直播流已结束，可以尝试刷新', actions: `${buttonHtml({ label: '刷新', variant: 'primary', id: 'hint-retry' })}` });
        bindHintActions();
      });
      player.load();
      S.session.player = player;
      S.session.playerProtocol = 'flv';
      S.session.playerReady = true;
      resumePlayback();
    } catch (error) {
      S.setHint({ text: `创建播放器失败：${error}`, actions: `${buttonHtml({ label: '重试', variant: 'primary', id: 'hint-retry' })}` });
      bindHintActions();
    }
  }
  /// 用户主动刷新：先清除「已放弃重连」标记再重取流。
  function manualRefreshStream() {
    S.session.stallRetries = 0;
    S.session.streamDead = false;
    refreshStream();
  }
  function bindHintActions() {
    S.hint.querySelector('#hint-retry')?.addEventListener('click', () => manualRefreshStream());
    S.hint.querySelector('#hint-switch')?.addEventListener('click', () => {
      if (S.session.lines.length > 1) playLine((S.session.lineIndex + 1) % S.session.lines.length);
      else showToast('当前没有其他线路');
    });
    S.hint.querySelector('#hint-browser')?.addEventListener('click', () => {
      S.openExternal(S.session.detail?.url || roomUrl(S.session.platform, S.session.roomId));
    });
    S.hint.querySelector('#hint-back-home')?.addEventListener('click', () => S.ctx.go('home'));
  }
  function buildLines(payload) {
    const lines = [];
    // 多数平台的 m3u8 清单不带 CODECS，编码由协议层随线路带过来。
    const codec = payload.video_codec || '';
    const hlsCodec = payload.hls_codec || codec;
    for (const url of payload.urls || []) lines.push({ url, protocol: 'flv', codec });
    for (const url of payload.hls_urls || []) lines.push({ url, protocol: 'hls', codec: hlsCodec });
    return lines;
  }
  async function refreshStream() {
    if (!S.session.key) return;
    const request = ++S.streamRequest;
    const keepLine = S.session.lineIndex;
    S.setHint({ spinner: true, text: '正在获取播放地址…' });
    try {
      // 同屏时 A 只要声音：audioOnly 让代理丢掉视频 tag。
      const payload = await api.play(S.session.key, S.session.qualityIndex, {
        audioOnly: S.session.audioOnly,
        forceHttps: state.settings.player.forceHttps,
        hevc: supportsHevc(),
      });
      if (S.session.destroyed || request !== S.streamRequest) return;
      S.session.lines = buildLines(payload);
      S.session.headers = payload.headers || [];
      // 切档、切音频不改动用户手选的线路。
      S.session.lineIndex = Math.min(keepLine, Math.max(0, S.session.lines.length - 1));
      S.session.lineFailures = 0;
      S.setQualityLabel();
      // 斗鱼地址按 expires_in 排续签，其它平台直接返回。
      startStreamRenew(payload.expires_in);
      if (!S.session.lines.length) {
        S.setHint({ text: '这个房间暂时没有可用的播放地址（可能未开播或限制地区）', actions: `${buttonHtml({ label: '重试', id: 'hint-retry' })}` });
        bindHintActions();
        return;
      }
      playLine(S.session.lineIndex);
    } catch (error) {
      if (S.session.destroyed || request !== S.streamRequest) return;
      S.setHint({
        text: `获取播放地址失败：${error}`,
        actions: `${buttonHtml({ label: '重试', variant: 'primary', id: 'hint-retry' })}`,
      });
      bindHintActions();
    }
  }
  Object.assign(S, {
    buildLines, destroyPlayer, scheduleReconnect, startStreamRenew, onLineError,
    playHls, playNow, resumePlayback, playLine, manualRefreshStream, refreshStream, bindHintActions,
  });
  // 续签的两条时间常量：兜底有效期与提前量。
  S.STREAM_RENEW_FALLBACK_S = 40 * 60;
  S.STREAM_RENEW_LEAD_S = 45;
  // 取流请求序号：连点清晰度、卡顿重取与手动刷新会并发，只认最后一次的结果。
  S.streamRequest = 0;
}
