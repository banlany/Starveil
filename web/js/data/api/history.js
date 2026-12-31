// 观看记录命令：读写、清空与合并都在 Rust（src-tauri/src/history.rs，与统计同库 stats.db）。
import { call, hasBackend } from './bridge.js';

export const historyApi = {
  async historyLoad() {
    if (!hasBackend()) return [];
    return (await call('history_load')) || [];
  },
  async historyRecord(entry) {
    if (!hasBackend()) return;
    await call('history_record', {
      platform: entry.platform,
      roomId: entry.room_id,
      title: entry.title,
      userName: entry.user_name,
      avatar: entry.avatar,
      cover: entry.cover,
      online: entry.online,
      area: entry.area,
      device: entry.device,
      watchedAt: entry.watched_at,
    });
  },
  async historyClear() {
    if (!hasBackend()) return;
    await call('history_clear');
  },
  async historyMerge(incoming, replace) {
    if (!hasBackend()) return 0;
    return Number(await call('history_merge', { incoming, replace })) || 0;
  },
};
