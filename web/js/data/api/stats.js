// 观看统计命令：存储、裁剪、聚合与合并都在 Rust（src-tauri/src/stats.rs）。
import { call, hasBackend } from './bridge.js';

const emptyStats = () => ({ v: 2, rooms: {} });

export const statsApi = {
  async statsMigrateLegacy(content) {
    if (!hasBackend()) return false;
    return Boolean(await call('stats_migrate_legacy', { content }));
  },
  async statsBumpVisit(platform, roomId, userName, cover, localDeviceId) {
    if (!hasBackend()) return;
    await call('stats_bump_visit', { platform, roomId, userName, cover, localDeviceId });
  },
  async statsAddWatchTime(platform, roomId, ms, localDeviceId) {
    if (!hasBackend()) return;
    await call('stats_add_watch_time', { platform, roomId, ms, localDeviceId });
  },
  async statsClear() {
    if (!hasBackend()) return;
    await call('stats_clear');
  },
  async statsLoad() {
    if (!hasBackend()) return emptyStats();
    return (await call('stats_load')) || emptyStats();
  },
  async statsView(range, deviceIds, localDeviceId) {
    if (!hasBackend()) return null;
    return call('stats_view', { range, deviceIds, localDeviceId });
  },
  async statsFollowActivity(days, localDeviceId) {
    if (!hasBackend()) return {};
    return (await call('stats_follow_activity', { days, localDeviceId })) || {};
  },
  async statsMerge(incoming, replace, localDeviceId) {
    if (!hasBackend()) return 0;
    return Number(await call('stats_merge', { incoming, replace, localDeviceId })) || 0;
  },
};
