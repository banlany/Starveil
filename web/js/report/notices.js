// 报告上线提示：年度 12 月 15 日起提示当年，每月 1 日起提示上月；
// 走统一提示条（ui/components/notice.js），已读或关闭后按 id 不再出现。
import { api } from '../data/api/index.js';
import { dismissNotice, publishNotice } from '../ui/components/index.js';
import { latestReports, reportNotifyText, reportTitle } from './period.js';

/// 拉取有数据的期间并发布当前可看的提示；年度优先于月报。
export async function refreshReportNotices(openReport) {
  let periods;
  try {
    periods = await api.reportPeriods();
  } catch {
    return;
  }
  const { year, month } = latestReports(periods);
  if (year) {
    publishNotice({
      id: `report:${year}`,
      kind: 'report',
      priority: 3,
      title: `${reportTitle(year)}已上线`,
      text: reportNotifyText(year),
      actionLabel: '查看',
      onAction: () => openReport?.(year),
    });
  }
  if (month) {
    publishNotice({
      id: `report:${month}`,
      kind: 'report',
      priority: 2,
      title: `${reportTitle(month)}已上线`,
      text: reportNotifyText(month),
      actionLabel: '查看',
      onAction: () => openReport?.(month),
    });
  }
}

/// 进入报告页即视为读过这一期。
export function markReportRead(period) {
  dismissNotice(`report:${period}`);
}
