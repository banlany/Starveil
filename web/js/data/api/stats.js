// 观看统计命令：存储、聚合与合并都在 Rust（src-tauri/src/stats.rs）。
import { call, hasBackend } from './bridge.js';

export const emptyStats = () => ({ v: 3, rooms: {}, areas: {}, hourly: [], sessions: [] });

export const statsApi = {
  async statsBumpVisit(platform, roomId, userName, avatar, cover, area, localDeviceId) {
    if (!hasBackend()) return;
    await call('stats_bump_visit', { platform, roomId, userName, avatar, cover, area, localDeviceId });
  },
  async statsAddWatchTime(platform, roomId, ms, localDeviceId) {
    if (!hasBackend()) return;
    await call('stats_add_watch_time', { platform, roomId, ms, localDeviceId });
  },
  async statsClear() {
    if (!hasBackend()) return;
    await call('stats_clear');
  },
  async dataUsage() {
    if (!hasBackend()) return null;
    return call('data_usage');
  },
  async cleanupOldData(cutoffDay, dryRun) {
    if (!hasBackend()) return null;
    return call('cleanup_old_data', { cutoffDay, dryRun: Boolean(dryRun) });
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
  async statsMerge(incoming, replace) {
    if (!hasBackend()) return 0;
    return Number(await call('stats_merge', { incoming, replace })) || 0;
  },
};
