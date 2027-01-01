// 观看报告内容渲染：封面、总览、平台、主播、节奏、陪伴与习惯。
// 数据由 Rust `report_load` 一次返回，这里只拼 DOM 与图表，不再请求后端。
import { avatarHtml, escapeHtml, formatWatchTime } from '../ui/components/index.js';
import { PLATFORM_META, platformIconHtml } from '../ui/icons.js';
import { deviceLabel } from '../data/device.js';
import { reportSubtitle } from './period.js';
import { renderHeatmap, bindHeatmaps } from './heatmap.js';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/// 封面上的主数字：拆成「数值 + 单位」，数值保留一位小数到整小时。
function headline(ms) {
  const value = Math.max(0, Number(ms) || 0);
  if (value >= 3600000) {
    const hours = value / 3600000;
    const digits = hours >= 100 ? 0 : 1;
    const text = hours.toFixed(digits).replace(/\.0$/, '');
    return { value: text, unit: '小时' };
  }
  if (value >= 60000) return { value: String(Math.round(value / 60000)), unit: '分钟' };
  return { value: String(Math.round(value / 1000)), unit: '秒' };
}

function formatNumber(value) {
  return new Intl.NumberFormat('zh-CN').format(Math.max(0, Number(value) || 0));
}

function platformLabel(platform) {
  return PLATFORM_META[platform]?.short || PLATFORM_META[platform]?.name || platform || '未知平台';
}

function percent(part, total) {
  const base = Number(total) || 0;
  if (base <= 0) return 0;
  return Math.round((Number(part) / base) * 100);
}

function deltaText(now, prev, label) {
  if (!(prev > 0)) return '';
  const diff = (now - prev) / prev;
  if (Math.abs(diff) < 0.005) return `与${label}持平`;
  const pct = Math.abs(diff * 100);
  const amount = pct >= 10 ? Math.round(pct) : pct.toFixed(1);
  return diff > 0 ? `比${label}多 ${amount}%` : `比${label}少 ${amount}%`;
}

function formatAxis(ms) {
  const value = Math.max(0, Number(ms) || 0);
  if (value <= 0) return '0';
  if (value < 3600000) return `${Math.max(1, Math.round(value / 60000))} 分`;
  const hours = value / 3600000;
  const text = hours >= 10 ? String(Math.round(hours)) : String(Math.round(hours * 10) / 10);
  return `${text} 小时`;
}

function section(title, body) {
  return `
    <section class="section-stack">
      <h3 class="section-heading">${escapeHtml(title)}</h3>
      ${body}
    </section>`;
}

function renderRankRow({ icon = '', initial = '', name, value, width, meta = '' }) {
  return `
    <div class="rank-row">
      <span class="rank-icon${icon ? '' : ' is-text'}" aria-hidden="true">${icon || escapeHtml(initial || '?')}</span>
      <div class="rank-main">
        <div class="rank-head">
          <span class="rank-name"><span>${escapeHtml(name)}</span></span>
          <span class="rank-value">${escapeHtml(value)}</span>
        </div>
        <span class="progress-track"><span class="progress-fill" style="width:${width}%"></span></span>
        ${meta ? `<span class="rank-meta">${escapeHtml(meta)}</span>` : ''}
      </div>
    </div>`;
}

// ------------------------------------------------------------ 各区块

function renderHero(report) {
  const main = headline(report.total_ms);
  const scope = report.kind === 'year' ? '这一年' : '这个月';
  const tagline =
    report.total_ms > 0
      ? `${scope}，你在 ${report.platforms.length || 1} 个平台看了 ${report.room_count} 位主播的直播。`
      : `${scope}还没有观看记录。`;
  return `
    <section class="report-hero">
      <div class="report-hero-top">
        <span class="report-badge">${escapeHtml(reportSubtitle(report.period))}</span>
        <h2 class="report-hero-title">${escapeHtml(report.kind === 'year' ? `${report.period} 年度观看报告` : `${report.period.split('-')[0]} 年 ${Number(report.period.split('-')[1])} 月观看月报`)}</h2>
        <p class="report-hero-tagline">${escapeHtml(tagline)}</p>
      </div>
      <div class="report-hero-total">
        <span class="report-hero-number">${escapeHtml(main.value)}</span>
        <span class="report-hero-unit">${escapeHtml(main.unit)}</span>
      </div>
      <div class="report-hero-meta">
        <span>累计观看时长</span>
        <span>${report.active_days} 天有观看</span>
        <span>${formatNumber(report.total_visits)} 次进房</span>
      </div>
    </section>`;
}

function renderOverview(report) {
  const activeRatio = report.elapsed_days > 0 ? Math.round((report.active_days / report.elapsed_days) * 100) : 0;
  const compare = deltaText(report.total_ms, report.prev_ms, report.kind === 'year' ? '去年' : '上月');
  const compareVisits = deltaText(report.total_visits, report.prev_visits, report.kind === 'year' ? '去年' : '上月');
  const compareNote = [compare ? `时长${compare}` : '', compareVisits ? `进房${compareVisits}` : ''].filter(Boolean).join(' · ');
  return section(
    '总览',
    `
    <div class="section-card report-overview">
      <div class="stat-grid">
        <div class="stat-cell"><span>总观看时长</span><strong>${escapeHtml(formatWatchTime(report.total_ms))}</strong></div>
        <div class="stat-cell"><span>观看天数</span><strong>${report.active_days} <small>/ ${report.elapsed_days} 天</small></strong></div>
        <div class="stat-cell"><span>日均时长</span><strong>${escapeHtml(formatWatchTime(report.avg_daily_ms))}</strong></div>
        <div class="stat-cell"><span>进房次数</span><strong>${formatNumber(report.total_visits)} <small>次</small></strong></div>
      </div>
      <div class="report-activity">
        <div class="report-activity-head">
          <span>观看活跃度</span>
          <span class="report-activity-days">${report.active_days} / ${report.elapsed_days} 天有观看</span>
          <strong>${activeRatio}%</strong>
        </div>
        <span class="progress-track"><span class="progress-fill" style="width:${Math.min(100, Math.max(0, activeRatio))}%"></span></span>
      </div>
      ${compareNote ? `<p class="report-note">${escapeHtml(compareNote)}</p>` : ''}
    </div>`,
  );
}

function renderPlatforms(report) {
  if (!report.platforms?.length) return '';
  const total = report.total_ms || 1;
  const rows = report.platforms
    .map((item) => {
      const share = percent(item.ms, total);
      const meta = `${item.rooms ? `${item.rooms} 位主播 · ` : ''}${formatNumber(item.visits)} 次进房`;
      return renderRankRow({
        icon: platformIconHtml(item.platform, 20),
        name: platformLabel(item.platform),
        value: `${formatWatchTime(item.ms)} · ${share}%`,
        width: Math.max(3, share),
        meta,
      });
    })
    .join('');
  return section('平台分布', `<div class="section-card"><div class="rank-list">${rows}</div></div>`);
}

function renderTopRooms(report) {
  const rooms = report.top_rooms || [];
  if (!rooms.length) return '';
  const [first, ...rest] = rooms;
  const firstLabel = report.kind === 'year' ? '年度最常看' : '本月最常看';
  const restRows = rest
    .map(
      (room) => `
        <div class="report-room-row">
          ${avatarHtml(room.user_name || room.room_id, room.avatar || room.cover, 36)}
          <div class="report-room-text">
            <span class="report-room-name">${escapeHtml(room.user_name || `房间 ${room.room_id}`)}</span>
            <span class="report-room-meta">${escapeHtml(platformLabel(room.platform))}</span>
          </div>
          <div class="report-room-value">
            <strong>${escapeHtml(formatWatchTime(room.ms))}</strong>
            <span>${formatNumber(room.visits)} 次</span>
          </div>
        </div>`,
    )
    .join('');
  const topShare = percent(first.ms, report.total_ms);
  return section(
    '常看主播',
    `
    <div class="section-card report-star-card">
      <div class="report-star">
        <span class="report-star-tag">${firstLabel}</span>
        <div class="report-star-main">
          ${avatarHtml(first.user_name || first.room_id, first.avatar || first.cover, 64)}
          <div class="report-star-text">
            <strong>${escapeHtml(first.user_name || `房间 ${first.room_id}`)}</strong>
            <span>${escapeHtml(platformLabel(first.platform))}</span>
          </div>
        </div>
        <div class="report-star-values">
          <span><strong>${escapeHtml(formatWatchTime(first.ms))}</strong>观看时长</span>
          <span><strong>${topShare}%</strong>总时长占比</span>
          <span><strong>${formatNumber(first.visits)}</strong>进房次数</span>
        </div>
      </div>
      ${restRows ? `<div class="report-rooms">${restRows}</div>` : ''}
    </div>`,
  );
}

function averageMs(items) {
  if (!items.length) return 0;
  return items.reduce((sum, item) => sum + (Number(item.ms) || 0), 0) / items.length;
}

function compareToAverage(ms, avg) {
  if (!(ms > 0) || !(avg > 0)) return '';
  const diff = (ms - avg) / avg;
  if (Math.abs(diff) < 0.01) return '与平均持平';
  const pct = Math.abs(diff * 100);
  const amount = pct >= 10 ? Math.round(pct) : pct.toFixed(1);
  return diff > 0 ? `比平均多 ${amount}%` : `比平均少 ${amount}%`;
}

function barDetailHtml(label, ms, avg, total) {
  if (label === null) {
    return '<span class="report-bars-detail-label">查看单项</span><span class="report-bars-detail-meta">点击柱子查看该时段</span>';
  }
  const value = ms > 0 ? formatWatchTime(ms) : '未观看';
  const meta = [];
  if (ms > 0) {
    if (total > 0) {
      const share = (ms / total) * 100;
      meta.push(share < 1 ? '占不足 1%' : `占 ${Math.round(share)}%`);
    }
    const compare = compareToAverage(ms, avg);
    if (compare) meta.push(compare);
  } else {
    meta.push('没有观看记录');
  }
  return `<span class="report-bars-detail-label">${escapeHtml(label)}</span><strong class="report-bars-detail-value">${escapeHtml(value)}</strong><span class="report-bars-detail-meta">${escapeHtml(meta.join(' · '))}</span>`;
}

function renderBars(items, { className = '', ariaLabel = '', avg = 0 } = {}) {
  const peak = Math.max(...items.map((item) => Number(item.ms) || 0), 0);
  const scale = peak > 0 ? peak : 1;
  const total = items.reduce((sum, item) => sum + (Number(item.ms) || 0), 0);
  const selectedIndex = peak > 0 ? items.findIndex((item) => (Number(item.ms) || 0) === peak) : -1;
  const bars = items
    .map((item, index) => {
      const ms = Number(item.ms) || 0;
      const ratio = ms > 0 ? Math.max(4, Math.round((ms / scale) * 100)) : 0;
      const selected = index === selectedIndex;
      const text = `${item.label || ''} · ${ms > 0 ? formatWatchTime(ms) : '未观看'}`;
      return `
        <button type="button" class="report-bar-item${selected ? ' is-selected' : ''}" data-index="${index}" data-label="${escapeHtml(item.label || '')}" data-ms="${ms}" aria-pressed="${selected ? 'true' : 'false'}" aria-label="${escapeHtml(text)}" title="${escapeHtml(text)}">
          <span class="report-bar-col"><span class="report-bar${ms > 0 ? '' : ' is-empty'}" style="height:${ratio}%"></span></span>
        </button>`;
    })
    .join('');
  const axes = items.map((item) => `<span>${escapeHtml(item.axis || '')}</span>`).join('');
  const avgRatio = avg > 0 ? Math.min(100, Math.max(0, (avg / scale) * 100)) : 0;
  const chosen = selectedIndex >= 0 ? items[selectedIndex] : null;
  const detail = barDetailHtml(chosen ? chosen.label || '' : null, chosen ? Number(chosen.ms) || 0 : 0, avg, total);
  return `
    <div class="report-bars ${className}" data-bars data-avg="${avg}">
      <div class="report-bars-body">
        <div class="report-bars-main">
          <div class="report-bars-area">
            <div class="report-bars-grid" aria-hidden="true"><span></span><span></span><span></span></div>
            ${avg > 0 ? `<span class="report-bars-avg" style="bottom:${avgRatio.toFixed(1)}%"></span>` : ''}
            <div class="report-bars-cols${selectedIndex >= 0 ? ' has-selection' : ''}" role="group" aria-label="${escapeHtml(ariaLabel)}">${bars}</div>
          </div>
          <div class="report-bars-axis" aria-hidden="true">${axes}</div>
        </div>
        <div class="report-bars-scale" aria-hidden="true">
          <span>${escapeHtml(formatAxis(peak))}</span>
          <span>${escapeHtml(formatAxis(peak / 2))}</span>
          <span>0</span>
        </div>
      </div>
      <div class="report-bars-detail" data-bars-detail aria-live="polite">${detail}</div>
    </div>`;
}

function renderChartCard(title, items, { className = '', ariaLabel = '' } = {}) {
  const avg = averageMs(items);
  return `
    <div class="section-card report-chart-card">
      <div class="report-chart-head">
        <div class="report-chart-title">${escapeHtml(title)}</div>
        <div class="report-chart-tools">
          ${
            avg > 0
              ? `<span class="report-chart-avg"><span class="report-chart-avg-line" aria-hidden="true"></span>平均 ${escapeHtml(formatAxis(avg))}</span>`
              : ''
          }
          <span class="report-chart-tip">点击柱子查看</span>
        </div>
      </div>
      ${renderBars(items, { className, ariaLabel, avg })}
    </div>`;
}

/// 柱图点击选中：切换柱子高亮并更新下方详情。
export function bindBars(container) {
  for (const root of container.querySelectorAll('[data-bars]')) {
    const cols = root.querySelector('.report-bars-cols');
    const detail = root.querySelector('[data-bars-detail]');
    if (!cols || !detail) continue;
    const avg = Number(root.dataset.avg) || 0;
    const buttons = [...cols.querySelectorAll('.report-bar-item')];
    const total = buttons.reduce((sum, button) => sum + (Number(button.dataset.ms) || 0), 0);
    cols.addEventListener('click', (event) => {
      const button = event.target.closest('.report-bar-item');
      if (!button || !cols.contains(button)) return;
      for (const other of buttons) {
        const selected = other === button;
        other.classList.toggle('is-selected', selected);
        other.setAttribute('aria-pressed', String(selected));
      }
      detail.innerHTML = barDetailHtml(button.dataset.label || '', Number(button.dataset.ms) || 0, avg, total);
    });
  }
}

function renderHeatmapCard(report, variant) {
  const heatmap = renderHeatmap(report, { variant });
  if (!heatmap) return '';
  return `
    <div class="section-card report-chart-card">
      <div class="report-chart-head">
        <div class="report-chart-title">${variant === 'year' ? '每日观看（全年）' : '每日观看'}</div>
        <span class="report-chart-tip">点击格子查看当天</span>
      </div>
      ${heatmap}
    </div>`;
}

function monthlyItems(report) {
  const items = Array.from({ length: 12 }, (_, index) => ({
    label: `${index + 1} 月`,
    axis: index % 2 === 0 || index === 11 ? `${index + 1}` : '',
    ms: 0,
  }));
  for (const day of report.days || []) {
    const month = Number(String(day.day).slice(5, 7));
    if (month >= 1 && month <= 12) items[month - 1].ms += day.ms || 0;
  }
  return items;
}

function renderRhythm(report) {
  const monthly = report.kind === 'year';
  const weekdays = WEEKDAYS.map((label, index) => ({ label, axis: label.replace('周', ''), ms: report.weekdays?.[index] || 0 }));
  const bestDay = (report.days || []).reduce((best, item) => (!best || item.ms > best.ms ? item : best), null);
  const bestWeekdayIndex = (report.weekdays || []).reduce((best, value, index, list) => (value > list[best] ? index : best), 0);
  const bestWeekdayValue = report.weekdays?.[bestWeekdayIndex] || 0;
  const records = [
    bestDay ? { label: '最投入的一天', value: bestDay.day, sub: formatWatchTime(bestDay.ms) } : null,
    bestWeekdayValue > 0 ? { label: '最活跃星期', value: WEEKDAYS[bestWeekdayIndex], sub: formatWatchTime(bestWeekdayValue) } : null,
    report.longest_streak > 0
      ? {
          label: '最长连续观看',
          value: `${report.longest_streak} 天`,
          sub: report.longest_streak > 1 ? `${report.longest_streak_start} 至 ${report.longest_streak_end}` : report.longest_streak_start,
        }
      : null,
  ].filter(Boolean);
  const charts = [renderHeatmapCard(report, monthly ? 'year' : 'month')];
  if (monthly) charts.push(renderChartCard('每月观看时长', monthlyItems(report), { className: 'is-months', ariaLabel: '每月观看时长' }));
  charts.push(renderChartCard('星期偏好', weekdays, { className: 'is-weekdays', ariaLabel: '星期偏好' }));
  return section(
    '观看节奏',
    `
    ${charts.filter(Boolean).join('')}
    ${
      records.length
        ? `<div class="report-records">${records
            .map(
              (item) => `
            <div class="section-card report-record">
              <span>${escapeHtml(item.label)}</span>
              <strong>${escapeHtml(item.value)}</strong>
              <small>${escapeHtml(item.sub)}</small>
            </div>`,
            )
            .join('')}</div>`
        : ''
    }`,
  );
}

function renderHours(report) {
  const hours = (report.hours || []).map((ms, hour) => ({
    label: `${String(hour).padStart(2, '0')}:00`,
    axis: hour % 6 === 0 || hour === 23 ? `${hour}` : '',
    ms,
  }));
  const peakMs = Math.max(...hours.map((item) => item.ms), 0);
  if (peakMs <= 0) {
    return section(
      '观看时段',
      `<div class="section-card"><p class="report-empty-note">时段数据从本版本开始记录，更早的观看没有小时明细。</p></div>`,
    );
  }
  const peakHour = hours.findIndex((item) => item.ms === peakMs);
  const activeHours = hours.map((item, hour) => (item.ms > 0 ? hour : -1)).filter((hour) => hour >= 0);
  const earliest = activeHours[0];
  const latest = activeHours[activeHours.length - 1];
  return section(
    '观看时段',
    `
    ${renderChartCard('按小时分布（0–23 时）', hours, { className: 'is-hours', ariaLabel: '按小时观看时长' })}
    <div class="report-records">
      <div class="section-card report-record"><span>最常观看时段</span><strong>${String(peakHour).padStart(2, '0')}:00</strong><small>${escapeHtml(formatWatchTime(peakMs))}</small></div>
      <div class="section-card report-record"><span>最早 / 最晚看过</span><strong>${String(earliest).padStart(2, '0')}:00 – ${String(latest).padStart(2, '0')}:00</strong><small>按有观看的小时</small></div>
    </div>`,
  );
}

function renderAreas(report) {
  if (!report.areas?.length) return '';
  const total = report.total_ms || 1;
  const rows = report.areas
    .map((item) => {
      const share = percent(item.ms, total);
      return renderRankRow({
        initial: Array.from(String(item.area || '?'))[0] || '?',
        name: item.area,
        value: `${formatWatchTime(item.ms)} · ${share}%`,
        width: Math.max(3, share),
        meta: `${formatNumber(item.visits)} 次进房`,
      });
    })
    .join('');
  return section('分区偏好', `<div class="section-card"><div class="rank-list">${rows}</div></div>`);
}

function renderCompanion(report) {
  const scope = report.kind === 'year' ? '这一年' : '这个月';
  const cards = [];
  if (report.companion) {
    const room = report.companion;
    cards.push(`
      <div class="section-card report-feature-card">
        <span class="report-feature-label">陪伴最久</span>
        <div class="report-feature-main">
          ${avatarHtml(room.user_name || room.room_id, room.avatar || room.cover, 48)}
          <div class="report-feature-text">
            <strong>${escapeHtml(room.user_name || `房间 ${room.room_id}`)}</strong>
            <span>最早在 ${escapeHtml(room.first_day)} 看过</span>
          </div>
        </div>
        <div class="report-feature-values">
          <span><strong>${formatWatchTime(room.ms)}</strong>${scope}观看</span>
          <span><strong>${room.watched_days} 天</strong>有观看</span>
        </div>
      </div>`);
  }
  if (report.new_room_count > 0) {
    const names = (report.new_rooms || [])
      .slice(0, 5)
      .map((room) => `<span class="report-chip">${escapeHtml(room.user_name || `房间 ${room.room_id}`)}</span>`)
      .join('');
    cards.push(`
      <div class="section-card report-feature-card">
        <span class="report-feature-label">新发现主播</span>
        <div class="report-feature-count"><strong>${report.new_room_count}</strong><span>位</span></div>
        <p class="report-feature-desc">${scope}第一次进房的主播${names ? `，包括 ${names}` : ''}</p>
      </div>`);
  }
  if (!cards.length) return '';
  return section('陪伴与发现', `<div class="report-features">${cards.join('')}</div>`);
}

function renderSessions(report) {
  const scope = report.kind === 'year' ? '这一年' : '这个月';
  if (!report.session_count) {
    return section(
      '单次观看',
      `<div class="section-card"><p class="report-empty-note">单次观看数据从本版本开始记录，更早的观看只保留每日合计。</p></div>`,
    );
  }
  const longest = report.session_longest;
  return section(
    '单次观看',
    `
    <div class="report-records">
      <div class="section-card report-record"><span>${scope}进房</span><strong>${formatNumber(report.total_visits)} 次</strong><small>进房次数</small></div>
      <div class="section-card report-record"><span>平均每次观看</span><strong>${escapeHtml(formatWatchTime(report.session_avg_ms))}</strong><small>按 ${report.session_count} 次播放会话</small></div>
      ${
        longest
          ? `<div class="section-card report-record"><span>最长一次观看</span><strong>${escapeHtml(formatWatchTime(longest.ms))}</strong><small>${escapeHtml(longest.user_name || `房间 ${longest.room_id}`)} · ${escapeHtml(platformLabel(longest.platform))}</small></div>`
          : ''
      }
    </div>`,
  );
}

function renderDevices(report) {
  const devices = report.devices || [];
  if (!devices.length) return '';
  const total = report.total_ms || 1;
  const rows = devices
    .map((item) => {
      const name = item.device ? deviceLabel(item.device) : '未知设备';
      const share = percent(item.ms, total);
      return renderRankRow({
        initial: Array.from(String(name || '?'))[0] || '?',
        name,
        value: `${formatWatchTime(item.ms)} · ${share}%`,
        width: Math.max(3, share),
        meta: `${formatNumber(item.visits)} 次进房`,
      });
    })
    .join('');
  return section('观看设备', `<div class="section-card"><div class="rank-list">${rows}</div></div>`);
}

/// 规则生成的关键词：只由数据条件决定，取前三个。
function buildHighlights(report) {
  const scope = report.kind === 'year' ? '这一年' : '这个月';
  const tags = [];
  const hours = report.hours || [];
  const peakHour = hours.reduce((best, value, index, list) => (value > list[best] ? index : best), 0);
  const peakHourMs = hours[peakHour] || 0;
  const activeRatio = report.elapsed_days > 0 ? report.active_days / report.elapsed_days : 0;
  const topShare = report.total_ms > 0 ? (report.top_rooms?.[0]?.ms || 0) / report.total_ms : 0;
  if (report.platforms?.length >= 3) tags.push({ label: '全平台巡礼', text: `${scope}逛了 ${report.platforms.length} 个平台` });
  if (activeRatio >= 0.7) tags.push({ label: '全勤观众', text: `${scope}有 ${report.active_days} 天打开了直播` });
  if (topShare >= 0.4) tags.push({ label: '专注守候', text: `超过 ${Math.round(topShare * 100)}% 的时间留给了同一位主播` });
  if (peakHourMs > 0 && (peakHour >= 22 || peakHour <= 4)) tags.push({ label: '深夜陪伴', text: `最常在 ${String(peakHour).padStart(2, '0')} 点看直播` });
  if (report.longest_streak >= 7) tags.push({ label: '长情陪伴', text: `连续 ${report.longest_streak} 天来看直播` });
  if (report.session_avg_ms >= 30 * 60000) tags.push({ label: '深度观看', text: `平均每次看 ${formatWatchTime(report.session_avg_ms)}` });
  if (report.new_room_count >= (report.kind === 'year' ? 15 : 5)) tags.push({ label: '探索新主播', text: `${scope}新看了 ${report.new_room_count} 位主播` });
  return tags.slice(0, 3);
}

function renderSummary(report) {
  const scope = report.kind === 'year' ? '这一年' : '这个月';
  const tags = buildHighlights(report);
  const parts = [`${scope}，你在 ${report.platforms.length || 0} 个平台共观看 ${formatWatchTime(report.total_ms)}，${report.active_days} 天有观看。`];
  if (report.companion) {
    parts.push(`陪伴最久的是「${report.companion.user_name || `房间 ${report.companion.room_id}`}」，最早在 ${report.companion.first_day} 看过。`);
  }
  if (report.top_rooms?.[0]) {
    parts.push(`最常看的是「${report.top_rooms[0].user_name || `房间 ${report.top_rooms[0].room_id}`}」。`);
  }
  return section(
    report.kind === 'year' ? '年度关键词' : '本月关键词',
    `
    ${
      tags.length
        ? `<div class="report-tags">${tags
            .map(
              (tag) => `
            <div class="section-card report-tag">
              <strong>${escapeHtml(tag.label)}</strong>
              <small>${escapeHtml(tag.text)}</small>
            </div>`,
            )
            .join('')}</div>`
        : ''
    }
    <div class="section-card report-summary-card">
      <p class="report-summary-text">${escapeHtml(parts.join(''))}</p>
      <p class="report-empty-note">时段、分区与单次观看数据从本版本开始记录。</p>
    </div>`,
  );
}

/// 渲染整份报告到容器；没有任何观看数据时只显示空态。
export function renderReport(container, report) {
  container.replaceChildren();
  if (!report || ((report.total_ms || 0) <= 0 && (report.total_visits || 0) <= 0)) {
    const empty = document.createElement('p');
    empty.className = 'report-empty-note report-empty';
    empty.textContent = '这个期间还没有观看数据。';
    container.appendChild(empty);
    return;
  }
  const wrapper = document.createElement('div');
  wrapper.className = 'report-sections';
  wrapper.innerHTML = [
    renderHero(report),
    renderOverview(report),
    renderPlatforms(report),
    renderTopRooms(report),
    renderRhythm(report),
    renderHours(report),
    renderAreas(report),
    renderCompanion(report),
    renderSessions(report),
    renderDevices(report),
    renderSummary(report),
  ].join('');
  container.appendChild(wrapper);
  bindHeatmaps(wrapper, report);
  bindBars(wrapper);
}
