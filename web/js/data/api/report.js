// 观看报告命令：聚合在 Rust（src-tauri/src/report.rs），报告页取整份结构。
import { call, hasBackend } from './bridge.js';

export const reportApi = {
  async reportPeriods() {
    if (!hasBackend()) return { months: [], years: [] };
    return (await call('report_periods')) || { months: [], years: [] };
  },
  async reportLoad(period) {
    if (!hasBackend()) return null;
    return call('report_load', { period });
  },
};
