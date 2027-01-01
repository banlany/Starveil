// 每日观看热力图：按周分列、周一至周日分行，颜色分 4 档表示当天观看时长。
// 默认选中当月/全年观看最久的一天，点击格子切换右侧（竖屏为下方）详情。
import { escapeHtml, formatWatchTime } from '../ui/components/index.js';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const WEEKDAY_MARKS = ['一', '三', '五', '日'];
const HOUR_MS = 3600000;
const LEVEL_STEPS = [4 * HOUR_MS, 2 * HOUR_MS, HOUR_MS];

function pad2(value) {
  return String(value).padStart(2, '0');
}

function dayKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseDay(day) {
  const [year, month, date] = String(day || '').split('-').map(Number);
  if (!year || !month || !date) return null;
  return new Date(year, month - 1, date);
}

function levelOf(ms) {
  if (!(ms > 0)) return 0;
  if (ms >= LEVEL_STEPS[0]) return 4;
  if (ms >= LEVEL_STEPS[1]) return 3;
  if (ms >= LEVEL_STEPS[2]) return 2;
  return 1;
}

/// 热力图展示到「已经过的日期」：统计区间内截至报告生成当天，已结束的期间即完整区间。
function rangeEnd(report) {
  const start = parseDay(report.start_day);
  if (!start) return null;
  const total = Number(report.elapsed_days) || 0;
  const span = Math.min(total > 0 ? total : Number(report.days_in_period) || 0, Number(report.days_in_period) || total);
  if (span > 0) {
    const end = new Date(start);
    end.setDate(end.getDate() + span - 1);
    return end;
  }
  return parseDay(report.end_day);
}

function build(report) {
  const start = parseDay(report.start_day);
  const end = rangeEnd(report);
  if (!start || !end) return { days: [], lead: 0, tail: 0, weeks: 0, months: [], best: null };

  const map = new Map((report.days || []).map((item) => [item.day, item]));
  const days = [];
  const cursor = new Date(start);
  while (cursor <= end) {
    const key = dayKey(cursor);
    const item = map.get(key);
    days.push({ day: key, date: new Date(cursor), ms: Number(item?.ms) || 0, visits: Number(item?.visits) || 0 });
    cursor.setDate(cursor.getDate() + 1);
  }

  const lead = (start.getDay() + 6) % 7;
  const tail = (7 - ((lead + days.length) % 7)) % 7;
  const weeks = (lead + days.length + tail) / 7;

  const months = [];
  days.forEach((item, index) => {
    if (item.date.getDate() === 1) {
      months.push({ col: Math.floor((lead + index) / 7), label: `${item.date.getMonth() + 1} 月` });
    }
  });

  let best = null;
  for (const item of days) {
    if (!best || item.ms > best.ms || (item.ms === best.ms && item.visits > best.visits)) best = item;
  }
  if (best && best.ms <= 0 && best.visits <= 0) best = null;

  return { days, lead, tail, weeks, months, best };
}

function dayLabel(item) {
  const weekday = WEEKDAYS[(item.date.getDay() + 6) % 7];
  const date = `${item.date.getFullYear()} 年 ${item.date.getMonth() + 1} 月 ${item.date.getDate()} 日 ${weekday}`;
  if (item.ms > 0) return `${date}，观看 ${formatWatchTime(item.ms)}`;
  return `${date}，未观看`;
}

function compareAverage(ms, avg) {
  if (!(ms > 0) || !(avg > 0)) return '';
  const diff = (ms - avg) / avg;
  if (Math.abs(diff) < 0.01) return '与日均持平';
  const pct = Math.abs(diff * 100);
  const amount = pct >= 10 ? Math.round(pct) : pct.toFixed(1);
  return diff > 0 ? `比日均多 ${amount}%` : `比日均少 ${amount}%`;
}

function detailHtml(day, report, variant) {
  if (!day) {
    return '<span class="report-heat-date">选择日期</span><strong class="report-heat-value">点击格子查看</strong><span class="report-heat-meta">查看当天观看时长与进房次数</span>';
  }
  const weekday = WEEKDAYS[(day.date.getDay() + 6) % 7];
  const dateText =
    variant === 'year'
      ? `${day.date.getFullYear()} 年 ${day.date.getMonth() + 1} 月 ${day.date.getDate()} 日 · ${weekday}`
      : `${day.date.getMonth() + 1} 月 ${day.date.getDate()} 日 · ${weekday}`;
  const value = day.ms > 0 ? formatWatchTime(day.ms) : '未观看';
  const meta = [];
  if (day.visits > 0) meta.push(`${day.visits} 次进房`);
  const compare = compareAverage(day.ms, report.avg_daily_ms);
  if (compare) meta.push(compare);
  if (!meta.length) meta.push(day.ms > 0 ? '当天有观看记录' : '当天没有观看');
  return `<span class="report-heat-date">${escapeHtml(dateText)}</span><strong class="report-heat-value">${escapeHtml(value)}</strong><span class="report-heat-meta">${escapeHtml(meta.join(' · '))}</span>`;
}

function cellHtml(item, selected) {
  const level = levelOf(item.ms);
  const label = dayLabel(item);
  return `<button type="button" class="report-heat-cell report-heat-l${level}${selected ? ' is-selected' : ''}" data-day="${item.day}" aria-pressed="${selected ? 'true' : 'false'}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"></button>`;
}

function blanks(count) {
  return Array.from({ length: count }, () => '<span class="report-heat-blank" aria-hidden="true"></span>').join('');
}

/// 单张热力图（不含外层卡片），variant 为 month 或 year。
export function renderHeatmap(report, { variant = 'month' } = {}) {
  const data = build(report);
  if (!data.days.length) return '';
  const selected = data.best;
  const cells = [
    blanks(data.lead),
    data.days.map((item) => cellHtml(item, selected?.day === item.day)).join(''),
    blanks(data.tail),
  ].join('');
  const monthRow =
    variant === 'year'
      ? `<div class="report-heat-months" style="grid-template-columns:repeat(${data.weeks}, var(--heat-cell))" aria-hidden="true">${data.months
          .map((item) => `<span class="report-heat-month" style="grid-column:${item.col + 1}">${item.label}</span>`)
          .join('')}</div>`
      : '';
  const summary = [`${data.days.filter((item) => item.ms > 0).length} 天有观看`];
  if (report.avg_daily_ms > 0) summary.push(`日均 ${formatWatchTime(report.avg_daily_ms)}`);
  return `
    <div class="report-heatmap is-${variant}" data-heatmap="${variant}">
      <div class="report-heat-body">
        <div class="report-heat-scroll">
          <div class="report-heat-inner${variant === 'year' ? ' has-months' : ''}">
            ${variant === 'year' ? monthRow : ''}
            <div class="report-heat-weekdays" aria-hidden="true">${WEEKDAY_MARKS.map((label, index) => `<span style="grid-row:${index * 2 + 1}">${label}</span>`).join('')}</div>
            <div class="report-heat-grid" role="group" aria-label="每日观看热力图">${cells}</div>
          </div>
        </div>
        <div class="report-heat-detail" data-heat-detail aria-live="polite">${detailHtml(selected, report, variant)}</div>
      </div>
      <div class="report-heat-footer">
        <div class="report-heat-legend" aria-hidden="true">
          <span>少</span>
          ${[0, 1, 2, 3, 4].map((level) => `<span class="report-heat-swatch report-heat-l${level}"></span>`).join('')}
          <span>多</span>
        </div>
        <span class="report-heat-summary">${escapeHtml(summary.join(' · '))}</span>
      </div>
    </div>`;
}

/// 渲染完成后绑定点击选中与年报初始横向定位。
export function bindHeatmaps(container, report) {
  for (const root of container.querySelectorAll('[data-heatmap]')) {
    const grid = root.querySelector('.report-heat-grid');
    const detail = root.querySelector('[data-heat-detail]');
    const scroll = root.querySelector('.report-heat-scroll');
    if (!grid || !detail) continue;
    const variant = root.dataset.heatmap || 'month';
    const data = build(report);
    const byDay = new Map(data.days.map((item) => [item.day, item]));

    grid.addEventListener('click', (event) => {
      const cell = event.target.closest('.report-heat-cell');
      if (!cell || !grid.contains(cell)) return;
      const day = byDay.get(cell.dataset.day);
      if (!day) return;
      for (const other of grid.querySelectorAll('.report-heat-cell.is-selected')) {
        other.classList.remove('is-selected');
        other.setAttribute('aria-pressed', 'false');
      }
      cell.classList.add('is-selected');
      cell.setAttribute('aria-pressed', 'true');
      detail.innerHTML = detailHtml(day, report, variant);
    });

    if (variant === 'year' && scroll && scroll.scrollWidth > scroll.clientWidth) {
      const selected = grid.querySelector('.report-heat-cell.is-selected');
      if (selected) {
        const cell = selected.getBoundingClientRect();
        const box = scroll.getBoundingClientRect();
        scroll.scrollLeft += cell.left - box.left - (box.width - cell.width) / 2;
      }
    }
  }
}
