// 报告期间查询：入口与通知共用，后端返回有数据的月份与年份，再按推出规则筛选。
import { api } from '../data/api/index.js';
import { releasedPeriods } from './period.js';

export async function loadReleasedPeriods(now = new Date()) {
  const periods = await api.reportPeriods().catch(() => null);
  return releasedPeriods(periods, now);
}
