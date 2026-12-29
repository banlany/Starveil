// 平台侧的请求：推荐、搜索、分类、进房、取流与弹幕连接。
import { normalizePlatform } from './platforms.js';
import { call, listCall, douyinSign, hasTauri, rememberDouyuSession, signDouyuKey, TAURI } from './bridge.js';
import { startDemoDanmaku } from './demo.js';

/// 后端枚举序列化成 PascalCase（`Bilibili`），列表里的平台统一收敛成小写 id。
function normalizeRooms(items) {
  return (items || []).map((item) => ({ ...item, platform: normalizePlatform(item.platform) }));
}

export const roomApi = {
  async recommend(platform, page = 1) {
    if (platform === 'douyin') {
      const sign = await douyinSign({ kind: 'recommend', page });
      return normalizeRooms(await listCall('recommend', { platform, page, ...sign }, platform));
    }
    return normalizeRooms(await listCall('recommend', { platform, page }, platform));
  },
  async search(platform, keyword) {
    // 抖音搜索不需要 a_bogus（实测带了也一样），但要登录态。
    return normalizeRooms(await listCall('search', { platform, keyword }, platform));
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
      return normalizeRooms(
        await listCall(
          'category_rooms',
          { platform, parentId, subId, name, page, ...sign },
          platform
        )
      );
    }
    return normalizeRooms(
      await listCall('category_rooms', { platform, parentId, subId, name, page }, platform)
    );
  },
  async openRoom(platform, roomId) {
    const normalized = normalizePlatform(platform);
    const payload = await call('open_room', { platform: normalized, roomId });
    if (payload?.detail) {
      payload.detail.platform = normalizePlatform(payload.detail.platform || platform);
    }
    if (normalized === 'douyu' && payload?.douyu_script) {
      const signed = rememberDouyuSession(payload);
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
    const hevc = Boolean(options.hevc);
    // 抖音多路画面：0 是主画面，1 起对应 openRoom 返回的 streams[].index。
    const stream = Number(options.streamIndex) || 0;
    if (key.startsWith('douyu:')) {
      const signed = signDouyuKey(key);
      return call('douyu_play', { key, index, signedArgs: signed, audioOnly, forceHttps });
    }
    return call('play', { key, index, audioOnly, forceHttps, hevc, stream });
  },
  // 抖音的弹幕握手要带 webmssdk 签名，由 room/danmaku-source.js 算好后传进来；其余平台忽略这两个参数。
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
