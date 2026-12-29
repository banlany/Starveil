// 直播间骨架：DOM 结构、共享状态与双路播放器。

import { createDualPlayback } from '../player/dual-player.js';
import { icon } from '../ui/icons.js';
import { state } from '../data/store/index.js';
import { portraitQuery } from '../core/layout.js';

export function initFrame(S) {
  S.platform = S.params.platform || state.platform;
  S.roomId = String(S.params.roomId || '');
  S.page = document.createElement('section');
  S.page.className = 'room-page is-paused';
  S.page.innerHTML = `
    <div class="room-main">
      <div class="stage" id="stage">
        <video id="player" playsinline preload="none"></video>
        <!-- 同屏播放的第二路。默认隐藏，开启后盖在 #player 上面：
             这时候 #player 只贡献声音（代理层已过滤掉视频），B 的画面在台前。
             放在弹幕层之前，弹幕仍然压在画面之上。 -->
        <video id="player-b" class="player-secondary" playsinline preload="none" muted></video>
        <!-- 只播放音频：这一路没有视频轨（代理层丢掉了视频 tag），
             画面位置留一个能点回来的标记，不然只是一块黑。 -->
        <div class="audio-only-badge" id="audio-only-badge" role="button" tabindex="0">
          ${icon('volume', 18)}<span>只播放音频</span><em>点此恢复画面</em>
        </div>
        <!-- A 的小窗关闭按钮：跟着小窗走，位置由 positionDualPip 同步。
             单独一个元素而不是塞进 video 里——video 不能有子元素。 -->
        <button class="pip-close" id="pip-close" type="button" title="关闭小窗" hidden>${icon('close', 13)}</button>
        <div class="gesture-dim" id="gesture-dim"></div>
        <div class="gesture-hud" id="gesture-hud"><span></span></div>
        <div class="danmaku-layer" id="danmaku-layer"></div>
        <div class="superchat-float-layer" id="superchat-float-layer"></div>
        <div class="stage-hint" id="stage-hint"><span class="big-spinner"></span><span>正在读取直播间…</span></div>
        <div class="room-topbar" id="room-topbar">
          <button class="back-btn" id="room-back" title="返回">${icon('back', 21)}</button>
          <div class="room-heading">
            <h1 id="room-title">正在读取房间…</h1>
            <div class="room-sub" id="room-sub"></div>
          </div>
          <div class="room-top-actions">
            <button class="overlay-btn icon-only" id="room-follow" title="关注列表">${icon('gridView', 18)}</button>
            <button class="overlay-btn icon-only" id="room-share" title="分享">${icon('share', 18)}</button>
            <button class="overlay-btn icon-only" id="room-more" title="更多">${icon('more', 18)}</button>
          </div>
        </div>
        <div class="player-controls" id="player-controls">
          <!-- 三段式：音量居左、全屏居右，中段按可用宽度收起。 -->
          <div class="pc-side pc-left">
            <button class="ctrl" id="ctrl-refresh" title="刷新直播流">${icon('refresh', 21)}</button>
            <div class="volume-wrap" id="volume-wrap">
              <button class="ctrl" id="ctrl-volume" title="静音">${icon('volume', 21)}</button>
              <!-- 音量条：桌面横屏靠 hover 在按钮右侧展开，竖屏改为按钮上方的浮层
                   （见 mobile.css 的竖屏规则），不再把右边的控件挤走。 -->
              <div class="volume-pop">
                <input type="range" id="volume-range" min="0" max="100" value="80" aria-label="音量" />
              </div>
            </div>
          </div>
          <div class="pc-mid" id="pc-mid">
            <span class="clock" id="player-clock">--:--:--</span>
            <span class="ctrl-spacer"></span>
            <button class="ctrl-text" id="ctrl-quality"><span class="ctrl-label" id="ctrl-quality-label">原画</span> ${icon('chevronUp', 13)}</button>
            <button class="ctrl-text" id="ctrl-line"><span class="ctrl-label" id="ctrl-line-label">线路 1</span> ${icon('chevronUp', 13)}</button>
            <button class="ctrl" id="ctrl-danmaku" title="弹幕开关">${icon('danmaku', 21)}</button>
            <button class="ctrl" id="ctrl-settings" title="设置">${icon('settings', 20)}</button>
            <button class="ctrl" id="ctrl-pip" title="画中画">${icon('screen', 20)}</button>
          </div>
          <div class="pc-side pc-right">
            <button class="ctrl" id="ctrl-fullscreen" title="全屏（F / 双击画面）">${icon('fullscreen', 21)}</button>
          </div>
        </div>
      </div>
      <aside class="room-chat" id="room-chat" data-tab="chat">
        <div class="chat-resizer" id="chat-resizer" title="拖动调整聊天区宽度"></div>
        <div class="chat-head">
          <span id="chat-avatar"></span>
          <div class="chat-head-text">
            <h3 id="chat-name">聊天</h3>
            <div class="chat-head-meta" id="chat-meta"></div>
            <div class="chat-head-stats" id="chat-stats"></div>
          </div>
          <div class="chat-head-actions">
            <button class="icon-btn sm" id="chat-follow" title="关注">${icon('follow', 17)}</button>
            <button class="icon-btn sm" id="chat-collapse" title="收起聊天区"><span class="dir-landscape">${icon('chevron', 17)}</span><span class="dir-portrait">${icon('chevronDown', 17)}</span></button>
          </div>
        </div>
        <div class="chat-tabs" id="chat-tabs">
          <button class="nav-tab active" data-tab="chat">聊天</button>
          <button class="nav-tab" data-tab="sc">SC<em id="superchat-count">0</em></button>
          <button class="nav-tab" data-tab="follow">关注</button>
          <button class="nav-tab" data-tab="settings">设置</button>
          <span class="tab-underline" aria-hidden="true"></span>
        </div>
        <div class="chat-body" id="chat-body">
          <div class="chat-status" id="chat-status" hidden></div>
          <div class="chat-list" id="chat-list"><div class="chat-pane" id="chat-pane"></div></div>
          <div class="sc-chat-layer" id="sc-chat-layer"></div>
        </div>
        <form class="chat-composer hidden" id="chat-composer" autocomplete="off">
          <span class="chat-composer-note hidden" id="chat-composer-note">发送的是平台弹幕，其他人也能看到</span>
          <input class="chat-input" id="chat-input" type="text" maxlength="100" placeholder="发个弹幕…" />
          <button class="chat-send" type="submit" title="发送">${icon('send', 17)}</button>
        </form>
        <button class="chat-to-bottom" id="chat-to-bottom" title="回到底部">${icon('chevronDown', 15)}<span>回到底部</span></button>
        <div class="sc-sheet-mask" id="sc-sheet-mask" hidden></div>
        <div class="sc-sheet" id="sc-sheet" role="dialog" aria-modal="true" aria-label="醒目留言" hidden></div>
      </aside>
    </div>
    <button class="chat-expand hidden" id="chat-expand" title="展开聊天区"><span class="dir-landscape">${icon('chevronLeft', 17)}</span><span class="dir-portrait">${icon('chevronUp', 16)}</span><span class="ce-label">聊天</span></button>`;

  S.$ = (id) => S.page.querySelector(`#${id}`);
  S.stage = S.$('stage');
  S.video = S.$('player');
  S.videoB = S.$('player-b');
  S.audioOnlyBadge = S.$('audio-only-badge');
  S.layer = S.$('danmaku-layer');
  S.hint = S.$('stage-hint');
  S.clock = S.$('player-clock');
  S.volumeRange = S.$('volume-range');
  S.volumeWrap = S.$('volume-wrap');
  // 控制条中段；宽度不足时只压缩这里，两端音量与全屏不动。
  S.pcMid = S.$('pc-mid');
  S.chatList = S.$('chat-list');
  // 聊天栏的内容层：滚动仍由 chat-list 承担，翻页时只平移这一层。
  S.chatPane = S.$('chat-pane');
  // 竖屏 SC 浮层：压在聊天文字上层，翻页时与聊天层一起平移。
  S.scChatLayer = S.$('sc-chat-layer');
  S.chat = S.$('room-chat');
  S.chatToBottom = S.$('chat-to-bottom');
  S.composer = S.$('chat-composer');
  S.composerNote = S.$('chat-composer-note');
  S.chatInput = S.$('chat-input');

  S.session = {
    platform: S.platform,
    roomId: S.roomId,
    key: '',
    detail: null,
    qualities: [],
    // 多路画面（抖音多机位）：[{ index, label, qualities, default_quality }]。
    streams: [],
    qualityIndex: 0,
    headers: [],
    lineIndex: 0,
    player: null,
    // hls.js 累计加载的分片字节数，供播放统计算码率。
    bytesLoaded: 0,
    // 弹幕发送是否正在进行（防连点）。
    sendingDanmaku: false,
    // 弹幕连接状态 { state, reason }，供聊天栏顶部状态条使用。
    danmakuStatus: null,
    // 房间实时数据（贵宾、钻粉），随弹幕通道下发。
    stats: {},
    // 当前播放器对应的协议：'flv'（mpegts.js）或 'hls'（hls.js / 原生 HLS）。
    playerProtocol: '',
    // 线路列表：[{ url, protocol }]，FLV 在前、HLS 作为兜底在后。
    lines: [],
    messages: [],
    tab: 'chat',
    chatCollapsed: false,
    loading: true,
    failed: false,
    idleTimer: 0,
    clockTimer: 0,
    statsTimer: 0,
    danmakuStatsTimer: 0,
    danmakuStatsPanel: null,
    infoTimer: 0,
    refreshTimer: 0,
    scMessages: [],
    scHistory: [],
    // 屏上挂着的 SC 卡：独立于 scMessages，面板里归档不影响它。
    scFloats: [],
    // SC 面板视图：current = 正在显示，history = 历史归档。
    scView: 'active',
    scTimers: new Map(),
    // 悬浮层撤下的定时器（和上面按平台到期时间删列表的定时器不是一回事）。
    scFloatTimers: new Map(),
    scSweep: 0,
    followRefreshing: false,
    dedupe: new Map(),
    // 去重表上次按时间清理的时刻。
    dedupePrunedAt: 0,
    recentBlocked: 0,
    wakeBound: false,
    destroyed: false,
    // 小窗（PiP）期间的退出探测定时器，见 setPipMode。
    pipWatch: 0,
    // 同屏小窗的尺寸监听：舞台大小变了要重算小窗位置。
    pipObserver: null,
    danmakuEnabled: state.settings.danmaku.enabled !== false,
    follow: false,
    playerReady: false,
    lastUiWake: 0,
    // 音量是 -1 ~ 1 的数：正数有声，0 与负数静音。见 volume.js。
    volume: 0.8,
    lastVolume: 0.8,
    lineFailures: 0,
    // 直播流无进展时的连续自动重试上限。
    stallRetries: 0,
    // 自动重连已经放弃（下播/流彻底没了）。用户手动刷新时清掉。
    streamDead: false,
    // 断流重连计数：error 与 ended 共用，出画后清零，连续失败 3 次显示错误页。
    errorRetries: 0,
    reconnecting: false,
    // 斗鱼地址续签定时器（见 startStreamRenew）。
    renewTimer: 0,
    playStartedAt: 0,
    stallTimer: 0,
    lastProgressTime: 0,
    lastProgressAt: 0,
    // 观看时长统计：watchSince 为本段播放起点，watchPending 为待落盘的毫秒数。
    watchSince: 0,
    watchPending: 0,
    watchTimer: 0,
    // 同屏时 A 是否只取音频，仅由「只播放音频」开关决定。
    audioOnly: false,
    // 齿轮里的「只播放音频」：用户自己按下的那个开关，只对本次进房有效。
    audioOnlyUser: false,
    // 延迟播放秒数（0 表示关闭），只作用于 A。
    delaySec: 0,
    delayTimer: 0,
    delayHolding: false,
    // 当前弹幕连的是哪一路：'a'（本直播间）还是 'b'（同屏的另一个）。
    danmakuSource: 'a',
    // 已经施加在 A / B 上的延迟（秒）。时间偏移是相对调整，靠它算差值。
    dualDelayA: 0,
    dualDelayB: 0,
    // 面板里填的 B 地址（面板重画时输入框不会丢内容）与当前设定的偏移值。
    dualInput: '',
    dualOffset: 0,
    // 同屏布局：flip 为 true 表示 A 主画面、B 缩成小窗（点小窗切换）。
    dualFlip: false,
    // A 的小窗：on 为开关，x/y 为左上角占舞台的百分比（null 表示默认位置）。
    dualPip: { on: true, x: null, y: null },
    // 面板上 B 的独立音量（0~1），默认 0.5。
    dualVolumeB: 0.5,
  };
  state.room = S.session;

  // B 路播放器：独立取流与播放。
  S.dual = createDualPlayback(S.videoB, S.renderDualState);
  S.session.dual = S.dual;

  // 竖屏控制条按 线路 → 画质 → 时间 的顺序逐级收起，收起的项在「更多」菜单里仍有入口。
  // 只量中段 .pc-mid，两端音量与全屏不动。移动端与桌面窄窗共用。
  S.portraitQuery = portraitQuery;
  S.CONTROL_FADE = [
    ['ctrl-hide-line', 'ctrl-line'],
    ['ctrl-hide-quality', 'ctrl-quality'],
    ['ctrl-hide-clock', 'player-clock'],
  ];

}
