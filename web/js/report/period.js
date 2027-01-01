// 观看报告的期间规则与文案：
// 年度报告每年 12 月 15 日起可看当年（统计 1 月 1 日至 12 月 31 日，当年报告期间显示到当前日期）；
// 月度报告每月 1 日起可看上个月。已完成的报告随时可回看。

const YEAR_RULES = { month: 12, day: 15 };

function pad2(value) {
  return String(value).padStart(2, '0');
}

export function isMonthPeriod(period) {
  return /^\d{4}-\d{2}$/.test(String(period || ''));
}

export function isYearPeriod(period) {
  return /^\d{4}$/.test(String(period || ''));
}

export function isReportPeriod(period) {
  return isMonthPeriod(period) || isYearPeriod(period);
}

/// 当前日期之前最近一个完整月份的 `YYYY-MM`。
export function previousMonthKey(now = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth();
  if (month === 0) return `${year - 1}-12`;
  return `${year}-${pad2(month)}`;
}

export function monthKey(year, month) {
  return `${year}-${pad2(month)}`;
}

/// 报告此刻是否已到推出时间；未来月份与当年 12 月 15 日前的年度报告不可看。
export function isPeriodReleased(period, now = new Date()) {
  if (isMonthPeriod(period)) return period <= previousMonthKey(now);
  if (isYearPeriod(period)) {
    const year = Number(period);
    const current = now.getFullYear();
    if (year < current) return true;
    if (year > current) return false;
    return now.getMonth() + 1 > YEAR_RULES.month || (now.getMonth() + 1 === YEAR_RULES.month && now.getDate() >= YEAR_RULES.day);
  }
  return false;
}

/// 从有数据的期间里筛出已推出的，按最新在前；月份与年份各自倒序。
export function releasedPeriods(periods, now = new Date()) {
  const source = periods || {};
  const months = (Array.isArray(source.months) ? source.months : [])
    .filter((period) => isMonthPeriod(period) && isPeriodReleased(period, now))
    .sort((a, b) => b.localeCompare(a));
  const years = (Array.isArray(source.years) ? source.years : [])
    .filter((period) => isYearPeriod(period) && isPeriodReleased(period, now))
    .sort((a, b) => b.localeCompare(a));
  return { months, years };
}

/// 入口与提示用：当前可看的最新年度与最新月报。
export function latestReports(periods, now = new Date()) {
  const { months, years } = releasedPeriods(periods, now);
  return { year: years[0] || '', month: months[0] || '' };
}

/// 期间列表，按页面期切换的顺序：年度在前，随后月份倒序。
export function reportChoices(periods, now = new Date()) {
  const { months, years } = releasedPeriods(periods, now);
  return [...years, ...months];
}

export function reportTitle(period) {
  if (isYearPeriod(period)) return `${period} 年度观看报告`;
  if (isMonthPeriod(period)) {
    const [year, month] = period.split('-');
    return `${year} 年 ${Number(month)} 月观看月报`;
  }
  return '观看报告';
}

export function reportSubtitle(period, now = new Date()) {
  if (isYearPeriod(period)) {
    const year = Number(period);
    if (year === now.getFullYear()) {
      return `1 月 1 日 – ${now.getMonth() + 1} 月 ${now.getDate()} 日`;
    }
    return '1 月 1 日 – 12 月 31 日';
  }
  if (isMonthPeriod(period)) {
    const [year, month] = period.split('-');
    return `${year} 年 ${Number(month)} 月`;
  }
  return '';
}

export function reportNotifyText(period) {
  if (isYearPeriod(period)) return '看看这一年看了多久、最常陪你的是谁，以及今年的观看习惯。';
  return '回顾上个月的观看时长、常看主播与观看节奏。';
}

export function reportPeriodLabel(period) {
  if (isYearPeriod(period)) return `${period} 年度`;
  if (isMonthPeriod(period)) {
    const [year, month] = period.split('-');
    return `${year} 年 ${Number(month)} 月`;
  }
  return period;
}
