// Tauri 命令封装。浏览器里直接打开 web/ 时退化为演示数据，方便单独调样式。
import { douyinMsToken, signDouyinQuery } from './douyin-sign-bridge.js';

const TAURI = window.__TAURI__;
const hasTauri = Boolean(TAURI?.core?.invoke);
const invoke = hasTauri ? TAURI.core.invoke : null;

// 已接入的平台列表。
export const ENABLED_PLATFORMS = ['bilibili', 'douyu', 'huya', 'douyin', 'kuaishou'];
export const ALL_PLATFORMS = ['bilibili', 'douyu', 'huya', 'douyin', 'kuaishou'];

/// 后端枚举会序列化成 "Bilibili" 这种 PascalCase，统一收敛成小写 id。
export function normalizePlatform(value) {
  const text = String(value ?? '').toLowerCase();
  if (text.startsWith('bilibili')) return 'bilibili';
  if (text.startsWith('douyu')) return 'douyu';
  if (text.startsWith('huya')) return 'huya';
  if (text.startsWith('douyin')) return 'douyin';
  if (text.startsWith('kuaishou')) return 'kuaishou';
  return text;
}

export function isPlatformEnabled(platform) {
  return ENABLED_PLATFORMS.includes(platform);
}

// 斗鱼签名：脚本由后端按房间拉取，在 WebView 内用当前时间戳重新签名。
const douyuSessions = new Map();
const DOUYU_SESSION_LIMIT = 16;

function signDouyu(script, roomId, did) {
  if (!window.CryptoJS?.MD5) throw new Error('CryptoJS 未加载，无法计算斗鱼签名');
  const factory = new Function(`${script}\n;return ub98484234;`);
  const signer = factory();
  if (typeof signer !== 'function') throw new Error('斗鱼签名脚本没有返回函数');
  const signed = signer(String(roomId), String(did), String(Math.floor(Date.now() / 1000)));
  if (typeof signed !== 'string' || !signed.includes('sign=')) throw new Error('斗鱼签名结果为空');
  return signed;
}

export function roomUrl(platform, roomId) {
  switch (platform) {
    case 'bilibili':
      return `https://live.bilibili.com/${roomId}`;
    case 'douyu':
      return `https://www.douyu.com/${roomId}`;
    case 'huya':
      return `https://www.huya.com/${roomId}`;
    case 'douyin':
      return `https://live.douyin.com/${roomId}`;
    case 'kuaishou':
      return `https://live.kuaishou.com/u/${roomId}`;
    default:
      return '';
  }
}

export function canonicalImage(url) {
  if (!url) return '';
  let value = String(url).trim();
  if (value.startsWith('//')) value = `https:${value}`;
  if (value.startsWith('http://') && /(hdslb|biliimg|douyu|douyucdn|huya|msstatic|douyinpic|kuaishou)/i.test(value)) {
    value = `https://${value.slice(7)}`;
  }
  return value;
}

/// 让 CDN 返回缩略图，减少解码与显存开销。
export function coverImage(url, platform) {
  const value = canonicalImage(url);
  if (!value || platform !== 'bilibili' || !/hdslb\.com/i.test(value)) return value;
  const [base, query] = value.split('?');
  if (base.includes('@')) return value;
  return `${base}@480w_270h_1c.webp${query ? `?${query}` : ''}`;
}

/// 主播头像：B 站的 face 图动辄几百 KB，列表里只要几十像素，让 CDN 直接缩。
export function avatarImage(url, size = 22) {
  const value = canonicalImage(url);
  if (!value || !/hdslb\.com/i.test(value)) return value;
  const [base, query] = value.split('?');
  if (base.includes('@')) return value;
  const px = Math.max(48, Math.round(size * 3));
  return `${base}@${px}w_${px}h_1c.webp${query ? `?${query}` : ''}`;
}

export function categoryImage(url) {
  const value = canonicalImage(url);
  if (!value || !/hdslb\.com/i.test(value)) return value;
  const [base, query] = value.split('?');
  if (base.includes('@')) return value;
  return `${base}@96w_96h_1c.webp${query ? `?${query}` : ''}`;
}

export function formatOnline(value) {
  const number = Number(value) || 0;
  if (number >= 10000) {
    return `${(number / 10000).toFixed(1)}万`;
  }
  return String(number);
}

export function formatCount(value) {
  const number = Number(value) || 0;
  if (number >= 100000000) return `${(number / 100000000).toFixed(1)}亿`;
  if (number >= 10000) return `${(number / 10000).toFixed(1)}万`;
  return String(number);
}

async function call(command, args = {}) {
  if (!invoke) return demo(command, args);
  return invoke(command, args);
}

/// 虎牙的接口偶尔会直接返回 gzip 原始字节（上游未协商压缩），重试一次通常就正常。
async function callWithRetry(command, args = {}, attempts = 3, delay = 420) {
  let last;
  for (let index = 0; index < attempts; index += 1) {
    try {
      return await call(command, args);
    } catch (error) {
      last = error;
      if (index < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw last;
}

function listCall(command, args, platform) {
  return platform === 'huya' ? callWithRetry(command, args) : call(command, args);
}

// ---------------------------------------------------------------- 抖音列表签名
// 查询串由后端拼（douyin_query），前端只算 msToken 与 a_bogus 签名。
async function douyinSign({ kind, page = 1, partition = '' }) {
  // 浏览器演示模式（直接打开 web/）没有后端，签名拿不到查询串，直接跳过。
  if (!invoke) return {};
  const msToken = douyinMsToken();
  const query = await call('douyin_query', { kind, partition, page, msToken });
  const aBogus = await signDouyinQuery(query);
  return { msToken, aBogus };
}

// 系统已装字体的家族清单（`{ name, label }`）；只请求一次，非 Windows 返回空数组。
let fontListTask = null;
export function listFonts() {
  fontListTask ??= call('list_fonts')
    .then((list) => (Array.isArray(list) ? list : []))
    .catch(() => []);
  return fontListTask;
}

// ---------------------------------------------------------------- 命令

export const api = {
  async recommend(platform, page = 1) {
    if (platform === 'douyin') {
      const sign = await douyinSign({ kind: 'recommend', page });
      return listCall('recommend', { platform, page, ...sign }, platform);
    }
    return listCall('recommend', { platform, page }, platform);
  },
  search(platform, keyword) {
    // 抖音搜索不需要 a_bogus（实测带了也一样），但要登录态。
    return listCall('search', { platform, keyword }, platform);
  },
  searchAnchors(platform, keyword, page = 1) {
    return listCall('search_anchors', { platform, keyword, page }, platform);
  },
  categories(platform) {
    return listCall('categories', { platform }, platform);
  },
  async categoryRooms(platform, parentId, subId, name, page = 1) {
    if (platform === 'douyin') {
      const sign = await douyinSign({ kind: 'category', page, partition: subId });
      return listCall(
        'category_rooms',
        { platform, parentId, subId, name, page, ...sign },
        platform
      );
    }
    return listCall('category_rooms', { platform, parentId, subId, name, page }, platform);
  },
  async openRoom(platform, roomId) {
    const normalized = normalizePlatform(platform);
    const payload = await call('open_room', { platform: normalized, roomId });
    if (payload?.detail) {
      payload.detail.platform = normalizePlatform(payload.detail.platform || platform);
    }
    if (normalized === 'douyu' && payload?.douyu_script) {
      douyuSessions.delete(payload.key);
      douyuSessions.set(payload.key, {
        script: payload.douyu_script,
        did: payload.douyu_did,
        roomId: payload.detail.room_id,
      });
      while (douyuSessions.size > DOUYU_SESSION_LIMIT) {
        douyuSessions.delete(douyuSessions.keys().next().value);
      }
      const signed = signDouyu(payload.douyu_script, payload.detail.room_id, payload.douyu_did);
      payload.qualities = await call('douyu_qualities', { key: payload.key, signedArgs: signed });
    }
    return payload;
  },
  /// 批量拉一批房间的状态（关注刷新用）：一次 IPC，后端并发跑。
  async probeRooms(rooms, threads = 0) {
    const list = rooms.map((room) => ({
      platform: normalizePlatform(room.platform),
      room_id: String(room.room_id),
    }));
    const details = await call('probe_rooms', { rooms: list, threads: threads || null });
    for (const detail of details || []) {
      detail.platform = normalizePlatform(detail.platform);
    }
    return details || [];
  },
  // audioOnly 走代理的纯音频分支，视频 tag 在代理层丢弃。
  // forceHttps 由调用方按设置传入，后端把平台下发的 http 直链换成 https。
  async play(key, index, options = {}) {
    const audioOnly = Boolean(options.audioOnly);
    const forceHttps = Boolean(options.forceHttps);
    if (key.startsWith('douyu:')) {
      const session = douyuSessions.get(key);
      if (!session) throw new Error('斗鱼会话已失效，请重新进房');
      const signed = signDouyu(session.script, session.roomId, session.did);
      return call('douyu_play', { key, index, signedArgs: signed, audioOnly, forceHttps });
    }
    return call('play', { key, index, audioOnly, forceHttps });
  },
  // 抖音的弹幕握手要带 webmssdk 签名，由 room.js 算好后传进来；其余平台忽略这两个参数。
  startDanmaku(key, options = {}) {
    return call('start_danmaku', {
      key,
      signature: options.signature || null,
      userId: options.userId || null,
    });
  },
  stopDanmaku() {
    return call('stop_danmaku');
  },
  leaveRoom(key) {
    return call('leave_room', { key });
  },
  // 发送一条纯文本弹幕；需要该平台的登录态。
  sendDanmaku(key, text) {
    return call('send_danmaku', { key, text });
  },
  copyText(text) {
    return call('copy_text', { text });
  },
  // WebDAV 同步：地址由前端拼好整条 URL 传下去（含目录与文件名）。
  webdavTest(url, username, password, allowInsecureTls = false) {
    return call('webdav_test', { url, username, password, allowInsecureTls });
  },
  webdavUpload(url, username, password, content, allowInsecureTls = false) {
    return call('webdav_upload', { url, username, password, content, allowInsecureTls });
  },
  webdavDownload(url, username, password, allowInsecureTls = false) {
    return call('webdav_download', { url, username, password, allowInsecureTls });
  },
  // 局域网同步：HTTP 23244 + UDP 23245 发现；Rust 只中转，打包与合并由 importer 负责。
  lanSyncStart() {
    return call('lan_sync_start');
  },
  lanSyncStop() {
    return call('lan_sync_stop');
  },
  lanSyncSetName(name) {
    return call('lan_sync_set_device_name', { name });
  },
  lanSyncStatus() {
    return call('lan_sync_status');
  },
  lanSyncPeers() {
    return call('lan_sync_peers');
  },
  /// 取走尚未处理的对端配置包（取走即清空，避免重复弹窗）。
  lanSyncInbox() {
    return call('lan_sync_inbox');
  },
  lanSyncPush(address, port, token, content) {
    return call('lan_sync_push', { address, port, token, content });
  },
  lanSyncProbe(address, port) {
    return call('lan_sync_probe', { address, port });
  },
  openUrl(url) {
    return call('open_url', { url });
  },
  // 运行日志：Windows 打开所在目录，安卓弹分享面板（私有目录用户进不去）。
  openLogDir() {
    return call('open_log_dir');
  },
  /// 前端异常转发；浏览器演示模式下没有后端，静默丢弃。
  frontendLog(level, module, message) {
    return call('frontend_log', { level, module, message }).catch(() => {});
  },
  /// 读最近若干行日志（纯文本）。
  async readLog(lines = 300) {
    const text = await call('read_log', { lines });
    return typeof text === 'string' ? text : '';
  },
  clearLog() {
    return call('clear_log');
  },
  async logPath() {
    const path = await call('log_path');
    return typeof path === 'string' ? path : '';
  },
  async logLevel() {
    const level = await call('log_level');
    return typeof level === 'string' ? level : 'info';
  },
  async setLogLevel(level) {
    const next = await call('set_log_level', { level });
    return typeof next === 'string' ? next : level;
  },
  /// 是否记录日志。浏览器演示模式没有后端，按开启显示。
  async logEnabled() {
    if (!invoke) return true;
    return Boolean(await call('log_enabled'));
  },
  /// 开关日志记录；关闭后不再写入新内容，已有日志保留。
  async setLogEnabled(enabled) {
    if (!invoke) return Boolean(enabled);
    return Boolean(await call('set_log_enabled', { enabled: Boolean(enabled) }));
  },
  /// 安卓分享一段文本；桌面端由调用方改成复制到剪贴板。
  shareLogText(text) {
    return call('share_log_text', { text });
  },
  /// 安卓把文本存成文件并返回位置（写到「下载/Starveil」）。桌面端不走这里。
  saveExportFile(filename, content) {
    return call('save_export_file', { filename, content });
  },
  resolveInput(current, input) {
    return call('resolve_input', { current, input });
  },
  quitApp() {
    return call('quit_app');
  },
  /// 结束应用：安卓走 `finishAffinity`（正常关栈），桌面等同 quitApp。
  exitApp() {
    return call('exit_app');
  },
  /// 屏幕方向：`auto` / `portrait` / `landscape` / `sensor_landscape`，后者按重力选正向或反向横屏。
  /// 桌面端是空实现，不报错。
  setScreenOrientation(mode) {
    return call('set_screen_orientation', { mode });
  },
  /// 安卓系统栏配色：`color` 为 `#RRGGBB`，`light` 表示背景浅、图标用深色。桌面端空实现。
  setSystemBar(color, light) {
    return call('set_system_bar', { color, light });
  },
  /// 安卓沉浸式全屏：藏起/恢复系统栏。桌面端空实现（用浏览器 Fullscreen API）。
  setImmersive(enabled) {
    return call('set_immersive', { enabled });
  },
  /// 当前 GPU 模式：`auto` / `low` / `high` / `off`。非 Windows 恒为 `auto`。
  gpuMode() {
    return call('gpu_mode');
  },
  /// 写入 GPU 模式，重启后生效。非 Windows 空实现。
  setGpuMode(mode) {
    return call('set_gpu_mode', { mode });
  },
  /// 安卓小窗（系统级画中画）。桌面端返回 false，前端会退回 HTML5 画中画。
  enterPictureInPicture() {
    return call('enter_picture_in_picture');
  },
  /// 是否正在小窗里；退出小窗没有系统通知，前端轮询这个来判断。
  inPictureInPicture() {
    return call('in_picture_in_picture');
  },
  setCookie(platform, cookie) {
    return call('set_cookie', { platform, cookie });
  },
  clearCookie(platform) {
    return call('clear_cookie', { platform });
  },
  loginStatus(platform, cookie) {
    return call('login_status', { platform, cookie });
  },
  // 打开独立的登录窗口（与主窗口共享 Cookie），登录后由后端读出来。
  openLoginWindow(platform) {
    return call('open_login_window', { platform });
  },
  captureLogin(platform) {
    return call('capture_login', { platform });
  },
  biliQrGenerate() {
    return call('bili_qr_generate');
  },
  biliQrPoll(key) {
    return call('bili_qr_poll', { key });
  },
  onDanmaku(handler) {
    // 浏览器里没有后端事件，用演示弹幕驱动布局/样式调试。
    if (!hasTauri) return startDemoDanmaku(handler);
    // 后端每 100ms 批量推送弹幕（danmaku-batch），这里摊开逐条交给调用方。
    return TAURI.event.listen('danmaku-batch', (event) => {
      const payload = event.payload;
      if (Array.isArray(payload)) {
        for (const message of payload) handler(message);
      } else if (payload) {
        handler(payload);
      }
    });
  },
  // 弹幕连接状态，供聊天栏顶部横幅使用。
  onDanmakuStatus(handler) {
    if (!hasTauri) return Promise.resolve(() => {});
    return TAURI.event.listen('danmaku-status', (event) => handler(event.payload));
  },
};

// ---------------------------------------------------------------- 演示弹幕

const DEMO_DM_USERS = ['夜航星', '看海的人', '阿岚', '小满', '不吃香菜', 'kim', '南风'];
const DEMO_DM_TEXTS = [
  '这波操作可以',
  '前面的等等我',
  '主播今天状态真好',
  '666666',
  '哈哈哈哈哈',
  '这个 BGM 是什么',
  '刚来，讲到哪了',
  '别急，马上就好',
  '打卡打卡',
  '笑死我了',
  '这画质也太清晰了',
  '有没有人一起看',
  '主播能再说一遍吗',
  '这波稳了',
  '我裂开了',
  '好家伙',
  '这操作太秀了',
  '刚下班就来了',
  '这局有点难啊',
  '对面有点东西',
  '弹幕护体[赞]',
  '这歌好听',
  '求个歌单',
  '第一次看，已关注',
  '这个点位记住了',
  '手速真快',
  '老粉报道',
  '看了三年了',
  '今天人好多',
  '这波血赚',
  '别浪别浪',
  '稳住，能赢',
  '这解说有意思',
  '画面好丝滑',
  '主播声音好听',
  '明天还播吗',
];

/// 演示用表情弹幕：内联 SVG，离线打开 web/ 也能看到表情混排效果。
const DEMO_EMOTICON = {
  key: '[赞]',
  url:
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E" +
    "%3Ccircle cx='10' cy='10' r='9' fill='%23ffcd00'/%3E" +
    "%3Ccircle cx='7' cy='8' r='1.3' fill='%23333'/%3E" +
    "%3Ccircle cx='13' cy='8' r='1.3' fill='%23333'/%3E" +
    "%3Cpath d='M6.2 12.2q3.8 3 7.6 0' stroke='%23333' stroke-width='1.3' fill='none' stroke-linecap='round'/%3E" +
    '%3C/svg%3E',
  width: 20,
  height: 20,
};

function startDemoDanmaku(handler) {
  let index = 0;
  const timer = setInterval(() => {
    const text = DEMO_DM_TEXTS[index % DEMO_DM_TEXTS.length];
    const payload = {
      user: DEMO_DM_USERS[index % DEMO_DM_USERS.length],
      text,
      color: index % 9 === 0 ? 0x66ccff : 0xffffff,
      position: index % 27 === 0 ? 1 : 0,
      system: false,
    };
    if (text.includes(DEMO_EMOTICON.key)) payload.emoticons = [DEMO_EMOTICON];
    handler(payload);
    index += 1;
  }, 300);
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------- 演示数据

const DEMO_TITLES = [
  '2026英雄联盟全球总决赛 · 瑞士轮',
  '新版本开荒，先测为敬',
  '深夜点唱，来听一首',
  '今天也要好好打排位',
  '主机区新游首发体验',
  '户外骑行 · 沿海公路',
  '绘画直播 · 角色设计',
  '一起看比赛！',
  '轻松聊天，随便问问',
  '冲榜上分中',
  '音乐电台 · 华语老歌',
  '桌面整理与代码日常',
];
const DEMO_USERS = ['夜航星', '阿澈', '小鹿乱撞', '青柠汽水', '一只猫饼', '远山', '拾光', '南风'];
const DEMO_GRADIENTS = [
  ['#1f3b73', '#0b1224'],
  ['#6e2244', '#1b0b12'],
  ['#174f3f', '#081713'],
  ['#5b3a15', '#1a1006'],
  ['#3c2b6e', '#120d24'],
  ['#622222', '#180808'],
];

function demoCover(index) {
  const [a, b] = DEMO_GRADIENTS[index % DEMO_GRADIENTS.length];
  const title = DEMO_TITLES[index % DEMO_TITLES.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><circle cx="${140 + (index % 5) * 90}" cy="${100 + (index % 3) * 60}" r="120" fill="rgba(255,255,255,.05)"/><text x="32" y="300" fill="rgba(255,255,255,.78)" font-size="34" font-family="Microsoft YaHei UI">${title.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function demoAvatar(index) {
  const [a, b] = DEMO_GRADIENTS[index % DEMO_GRADIENTS.length];
  const name = DEMO_USERS[index % DEMO_USERS.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="200" height="200" fill="url(#g)"/><text x="100" y="132" text-anchor="middle" fill="rgba(255,255,255,.82)" font-size="84" font-family="Microsoft YaHei UI">${name.slice(0, 1)}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function demoAnchors(platform = 'bilibili', count = 8) {
  return Array.from({ length: count }, (_, index) => ({
    platform,
    room_id: String(2000 + index),
    uid: String(480000 + index * 137),
    user_name: DEMO_USERS[index % DEMO_USERS.length],
    avatar: demoAvatar(index),
    live: index % 3 !== 0,
  }));
}

function demoRooms(platform = 'bilibili', count = 30) {
  return Array.from({ length: count }, (_, index) => ({
    platform,
    room_id: String(1000 + index),
    title: DEMO_TITLES[index % DEMO_TITLES.length],
    user_name: DEMO_USERS[index % DEMO_USERS.length],
    cover: demoCover(index),
    online: Math.max(120, 2800000 - index * 73000),
  }));
}

function demoTrees(platform) {
  const groups = {
    bilibili: [
      ['网游', ['英雄联盟', '无畏契约', '三角洲行动', 'CS2', 'APEX英雄', '守望先锋', 'DOTA2', '永劫无间', '魔兽世界']],
      ['手游', ['王者荣耀', '和平精英', '原神', '崩坏：星穹铁道', '第五人格', '明日方舟', '绝区零']],
      ['单机游戏', ['我的世界', '新游推荐', '独立游戏', '恐怖游戏', '生化危机']],
      ['娱乐', ['聊天室', '唱见', '虚拟主播', '户外']],
      ['知识', ['编程', '设计', '语言学习']],
    ],
    douyu: [
      ['网游', ['英雄联盟', 'DOTA2', 'CS2', '绝地求生', '永劫无间']],
      ['手游', ['王者荣耀', '和平精英', '原神']],
      ['娱乐', ['户外', '音乐', '舞蹈']],
    ],
    huya: [
      ['网游', ['英雄联盟', 'CS2', '绝地求生', 'DOTA2']],
      ['手游', ['王者荣耀', '和平精英']],
      ['娱乐', ['户外', '星秀']],
    ],
  };
  return (groups[platform] || groups.bilibili).map(([name, children], parentIndex) => ({
    id: String(parentIndex + 1),
    name,
    children: children.map((child, index) => ({
      id: String(parentIndex * 100 + index),
      name: child,
      parent_id: String(parentIndex + 1),
      pic: '',
    })),
  }));
}

async function demo(command, args) {
  await new Promise((resolve) => setTimeout(resolve, 120));
  switch (command) {
    case 'recommend':
      return demoRooms(args.platform, args.page > 1 ? 12 : 30);
    case 'search':
      return demoRooms(args.platform, 12).map((room, index) => ({
        ...room,
        title: `${args.keyword} · ${DEMO_TITLES[index % DEMO_TITLES.length]}`,
      }));
    case 'search_anchors':
      return demoAnchors(args.platform);
    case 'categories':
      return demoTrees(args.platform);
    case 'category_rooms':
      return demoRooms(args.platform, 24);
    case 'open_room':
      return {
        key: `${args.platform}:${args.roomId}`,
        detail: {
          platform: args.platform,
          room_id: args.roomId,
          title: DEMO_TITLES[0],
          user_name: DEMO_USERS[0],
          cover: demoCover(0),
          online: 13800000,
          viewers: 12745,
          guard_count: 36,
          live: true,
          area: '英雄联盟',
          intro: '演示房间',
          url: roomUrl(args.platform, args.roomId),
        },
        qualities: ['原画', '蓝光', '高清'],
      };
    case 'play':
      return { urls: [], hls_urls: [], headers: [] };
    case 'resolve_input':
      return { platform: args.current, room_id: args.input, is_short_link: false, raw: args.input };
    default:
      return null;
  }
}
