// 观看报告内容渲染：封面、总览、平台、主播、节奏、陪伴与习惯。
// 数据由 Rust `report_load` 一次返回，这里只拼 DOM 与图表，不再请求后端。
import { avatarHtml, escapeHtml } from '../ui/components/index.js';
import { PLATFORM_META, platformIconHtml } from '../ui/icons.js';
import { deviceLabel } from '../data/device.js';
import { reportSubtitle } from './period.js';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function formatDuration(ms) {
  const value = Math.max(0, Number(ms) || 0);
  const minutes = Math.round(value / 60000);
  if (minutes < 1) return `${Math.round(value / 1000)} 秒`;
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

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

function parseDay(day) {
  const [year, month, date] = String(day || '').split('-').map(Number);
  if (!year || !month || !date) return null;
  return new Date(year, month - 1, date);
}

function dayList(start, end) {
  const from = parseDay(start);
  const to = parseDay(end);
  if (!from || !to) return [];
  const out = [];
  const cursor = new Date(from);
  while (cursor <= to) {
    const year = cursor.getFullYear();
    const month = String(cursor.getMonth() + 1).padStart(2, '0');
    const day = String(cursor.getDate()).padStart(2, '0');
    out.push(`${year}-${month}-${day}`);
    cursor.setDate(cursor.getDate() + 1);
  }
  return out;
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
  return `
    <section class="report-section">
      <h3 class="report-heading">总览</h3>
      <div class="report-stats">
        <div class="report-stat"><span>总观看时长</span><strong>${escapeHtml(formatDuration(report.total_ms))}</strong></div>
        <div class="report-stat"><span>观看天数</span><strong>${report.active_days} <small>/ ${report.elapsed_days} 天</small></strong></div>
        <div class="report-stat"><span>日均时长</span><strong>${escapeHtml(formatDuration(report.avg_daily_ms))}</strong></div>
        <div class="report-stat"><span>进房次数</span><strong>${formatNumber(report.total_visits)} <small>次</small></strong></div>
      </div>
      <p class="report-note">
        观看活跃度 ${activeRatio}%${compare ? ` · 时长${escapeHtml(compare)}` : ''}${compareVisits ? ` · 进房${escapeHtml(compareVisits)}` : ''}
      </p>
    </section>`;
}

function renderPlatforms(report) {
  if (!report.platforms?.length) return '';
  const total = report.total_ms || 1;
  const rows = report.platforms
    .map((item, index) => {
      const share = percent(item.ms, total);
      const width = Math.max(3, share);
      return `
        <div class="report-rank">
          <span class="report-rank-no">${index + 1}</span>
          <div class="report-rank-main">
            <div class="report-rank-head">
              <span class="report-rank-name">${platformIconHtml(item.platform, 16)}<span>${escapeHtml(platformLabel(item.platform))}</span></span>
              <span class="report-rank-value">${escapeHtml(formatDuration(item.ms))} · ${share}%</span>
            </div>
            <span class="report-track"><span class="report-fill" style="width:${width}%"></span></span>
          </div>
        </div>`;
    })
    .join('');
  return `
    <section class="report-section">
      <h3 class="report-heading">平台分布</h3>
      <div class="report-ranks">${rows}</div>
    </section>`;
}

function renderTopRooms(report) {
  const rooms = report.top_rooms || [];
  if (!rooms.length) return '';
  const [first, ...rest] = rooms;
  const firstLabel = report.kind === 'year' ? '年度最常看' : '本月最常看';
  const restRows = rest
    .map(
      (room, index) => `
        <div class="report-room-row">
          <span class="report-rank-no">${index + 2}</span>
          ${avatarHtml(room.user_name || room.room_id, room.cover, 36)}
          <div class="report-room-text">
            <span class="report-room-name">${escapeHtml(room.user_name || `房间 ${room.room_id}`)}</span>
            <span class="report-room-meta">${escapeHtml(platformLabel(room.platform))}${room.area ? ` · ${escapeHtml(room.area)}` : ''}</span>
          </div>
          <div class="report-room-value">
            <strong>${escapeHtml(formatDuration(room.ms))}</strong>
            <span>${formatNumber(room.visits)} 次</span>
          </div>
        </div>`,
    )
    .join('');
  const topShare = percent(first.ms, report.total_ms);
  return `
    <section class="report-section">
      <h3 class="report-heading">常看主播</h3>
      <div class="report-star">
        <span class="report-star-tag">${firstLabel}</span>
        <div class="report-star-main">
          ${avatarHtml(first.user_name || first.room_id, first.cover, 64)}
          <div class="report-star-text">
            <strong>${escapeHtml(first.user_name || `房间 ${first.room_id}`)}</strong>
            <span>${escapeHtml(platformLabel(first.platform))}${first.area ? ` · ${escapeHtml(first.area)}` : ''}</span>
          </div>
        </div>
        <div class="report-star-values">
          <span><strong>${escapeHtml(formatDuration(first.ms))}</strong>观看时长</span>
          <span><strong>${topShare}%</strong>总时长占比</span>
          <span><strong>${formatNumber(first.visits)}</strong>进房次数</span>
        </div>
      </div>
      ${restRows ? `<div class="report-rooms">${restRows}</div>` : ''}
    </section>`;
}

function renderBars(items, { className = '', axisEvery = 0, max = 0, ariaLabel = '' } = {}) {
  const peak = max || Math.max(...items.map((item) => item.ms || 0), 1);
  const bars = items
    .map((item, index) => {
      const ratio = item.ms > 0 ? Math.max(4, Math.round((item.ms / peak) * 100)) : 0;
      const axis = axisEvery > 0 && (index % axisEvery === 0 || index === items.length - 1) ? item.axis || '' : '';
      return `
        <div class="report-bar-item" title="${escapeHtml(`${item.axis || item.label || ''} · ${formatDuration(item.ms)}`)}">
          <span class="report-bar-col"><span class="report-bar${item.ms > 0 ? '' : ' is-empty'}" style="height:${ratio}%"></span></span>
          <span class="report-bar-axis">${escapeHtml(axis)}</span>
        </div>`;
    })
    .join('');
  return `<div class="report-bars ${className}" role="img" aria-label="${escapeHtml(ariaLabel)}">${bars}</div>`;
}

function monthlyItems(report) {
  const items = Array.from({ length: 12 }, (_, index) => ({ label: `${index + 1} 月`, axis: index % 2 === 0 || index === 11 ? `${index + 1}` : '', ms: 0 }));
  for (const day of report.days || []) {
    const month = Number(String(day.day).slice(5, 7));
    if (month >= 1 && month <= 12) items[month - 1].ms += day.ms || 0;
  }
  return items;
}

function dailyItems(report) {
  const map = new Map((report.days || []).map((item) => [item.day, item.ms || 0]));
  return dayList(report.start_day, report.end_day).map((day) => {
    const date = Number(day.slice(8, 10));
    return { label: day, axis: date === 1 || date % 5 === 0 || day === report.end_day ? String(date) : '', ms: map.get(day) || 0 };
  });
}

function renderRhythm(report) {
  const monthly = report.kind === 'year';
  const items = monthly ? monthlyItems(report) : dailyItems(report);
  const weekdays = WEEKDAYS.map((label, index) => ({ label, axis: label.replace('周', ''), ms: report.weekdays?.[index] || 0 }));
  const bestDay = (report.days || []).reduce((best, item) => (!best || item.ms > best.ms ? item : best), null);
  const bestWeekdayIndex = (report.weekdays || []).reduce((best, value, index, list) => (value > list[best] ? index : best), 0);
  const bestWeekdayValue = report.weekdays?.[bestWeekdayIndex] || 0;
  const chartTitle = monthly ? '每月观看时长' : '每日观看时长';
  const records = [
    bestDay
      ? { label: '最投入的一天', value: bestDay.day, sub: formatDuration(bestDay.ms) }
      : null,
    bestWeekdayValue > 0 ? { label: '最活跃星期', value: WEEKDAYS[bestWeekdayIndex], sub: formatDuration(bestWeekdayValue) } : null,
    report.longest_streak > 0
      ? {
          label: '最长连续观看',
          value: `${report.longest_streak} 天`,
          sub: report.longest_streak > 1 ? `${report.longest_streak_start} 至 ${report.longest_streak_end}` : report.longest_streak_start,
        }
      : null,
  ].filter(Boolean);
  return `
    <section class="report-section">
      <h3 class="report-heading">观看节奏</h3>
      <div class="report-chart-card">
        <div class="report-chart-title">${chartTitle}</div>
        ${renderBars(items, { className: monthly ? 'is-months' : 'is-days', axisEvery: 1, ariaLabel: chartTitle })}
      </div>
      <div class="report-chart-card">
        <div class="report-chart-title">星期偏好</div>
        ${renderBars(weekdays, { className: 'is-weekdays', axisEvery: 1, ariaLabel: '星期偏好' })}
      </div>
      ${
        records.length
          ? `<div class="report-records">${records
              .map(
                (item) => `
              <div class="report-record">
                <span>${escapeHtml(item.label)}</span>
                <strong>${escapeHtml(item.value)}</strong>
                <small>${escapeHtml(item.sub)}</small>
              </div>`,
              )
              .join('')}</div>`
          : ''
      }
    </section>`;
}

function renderHours(report) {
  const hours = (report.hours || []).map((ms, hour) => ({
    label: `${String(hour).padStart(2, '0')}:00`,
    axis: hour % 6 === 0 ? `${hour}` : '',
    ms,
  }));
  const peakMs = Math.max(...hours.map((item) => item.ms), 0);
  if (peakMs <= 0) {
    return `
      <section class="report-section">
        <h3 class="report-heading">观看时段</h3>
        <p class="report-empty-note">时段数据从本版本开始记录，更早的观看没有小时明细。</p>
      </section>`;
  }
  const peakHour = hours.findIndex((item) => item.ms === peakMs);
  const activeHours = hours.map((item, hour) => (item.ms > 0 ? hour : -1)).filter((hour) => hour >= 0);
  const earliest = activeHours[0];
  const latest = activeHours[activeHours.length - 1];
  return `
    <section class="report-section">
      <h3 class="report-heading">观看时段</h3>
      <div class="report-chart-card">
        <div class="report-chart-title">按小时分布（0–23 时）</div>
        ${renderBars(hours, { className: 'is-hours', axisEvery: 6, ariaLabel: '按小时观看时长' })}
      </div>
      <div class="report-records">
        <div class="report-record"><span>最常观看时段</span><strong>${String(peakHour).padStart(2, '0')}:00</strong><small>${escapeHtml(formatDuration(peakMs))}</small></div>
        <div class="report-record"><span>最早 / 最晚看过</span><strong>${String(earliest).padStart(2, '0')}:00 – ${String(latest).padStart(2, '0')}:00</strong><small>按有观看的小时</small></div>
      </div>
    </section>`;
}

function renderAreas(report) {
  if (!report.areas?.length) return '';
  const total = report.total_ms || 1;
  const rows = report.areas
    .map((item, index) => {
      const share = percent(item.ms, total);
      return `
        <div class="report-rank">
          <span class="report-rank-no">${index + 1}</span>
          <div class="report-rank-main">
            <div class="report-rank-head">
              <span class="report-rank-name"><span>${escapeHtml(item.area)}</span></span>
              <span class="report-rank-value">${escapeHtml(formatDuration(item.ms))} · ${share}%</span>
            </div>
            <span class="report-track"><span class="report-fill" style="width:${Math.max(3, share)}%"></span></span>
          </div>
        </div>`;
    })
    .join('');
  return `
    <section class="report-section">
      <h3 class="report-heading">分区偏好</h3>
      <div class="report-ranks">${rows}</div>
    </section>`;
}

function renderCompanion(report) {
  const scope = report.kind === 'year' ? '这一年' : '这个月';
  const cards = [];
  if (report.companion) {
    const room = report.companion;
    cards.push(`
      <div class="report-feature-card">
        <span class="report-feature-label">陪伴最久</span>
        <div class="report-feature-main">
          ${avatarHtml(room.user_name || room.room_id, room.cover, 48)}
          <div class="report-feature-text">
            <strong>${escapeHtml(room.user_name || `房间 ${room.room_id}`)}</strong>
            <span>最早在 ${escapeHtml(room.first_day)} 看过${room.area ? ` · ${escapeHtml(room.area)}` : ''}</span>
          </div>
        </div>
        <div class="report-feature-values">
          <span><strong>${formatDuration(room.ms)}</strong>${scope}观看</span>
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
      <div class="report-feature-card">
        <span class="report-feature-label">新发现主播</span>
        <div class="report-feature-count"><strong>${report.new_room_count}</strong><span>位</span></div>
        <p class="report-feature-desc">${scope}第一次进房的主播${names ? `，包括 ${names}` : ''}</p>
      </div>`);
  }
  if (!cards.length) return '';
  return `
    <section class="report-section">
      <h3 class="report-heading">陪伴与发现</h3>
      <div class="report-features">${cards.join('')}</div>
    </section>`;
}

function renderSessions(report) {
  const scope = report.kind === 'year' ? '这一年' : '这个月';
  if (!report.session_count) {
    return `
      <section class="report-section">
        <h3 class="report-heading">单次观看</h3>
        <p class="report-empty-note">单次观看数据从本版本开始记录，更早的观看只保留每日合计。</p>
      </section>`;
  }
  const longest = report.session_longest;
  return `
    <section class="report-section">
      <h3 class="report-heading">单次观看</h3>
      <div class="report-records">
        <div class="report-record"><span>${scope}进房</span><strong>${formatNumber(report.total_visits)} 次</strong><small>进房次数</small></div>
        <div class="report-record"><span>平均每次观看</span><strong>${escapeHtml(formatDuration(report.session_avg_ms))}</strong><small>按 ${report.session_count} 次播放会话</small></div>
        ${
          longest
            ? `<div class="report-record"><span>最长一次观看</span><strong>${escapeHtml(formatDuration(longest.ms))}</strong><small>${escapeHtml(longest.user_name || `房间 ${longest.room_id}`)} · ${escapeHtml(platformLabel(longest.platform))}</small></div>`
            : ''
        }
      </div>
    </section>`;
}

function renderDevices(report) {
  const devices = report.devices || [];
  if (!devices.length) return '';
  const total = report.total_ms || 1;
  const rows = devices
    .map((item, index) => {
      const name = item.device ? deviceLabel(item.device) : '未知设备';
      const share = percent(item.ms, total);
      return `
        <div class="report-rank">
          <span class="report-rank-no">${index + 1}</span>
          <div class="report-rank-main">
            <div class="report-rank-head">
              <span class="report-rank-name"><span>${escapeHtml(name)}</span></span>
              <span class="report-rank-value">${escapeHtml(formatDuration(item.ms))} · ${share}%</span>
            </div>
            <span class="report-track"><span class="report-fill" style="width:${Math.max(3, share)}%"></span></span>
          </div>
        </div>`;
    })
    .join('');
  return `
    <section class="report-section">
      <h3 class="report-heading">观看设备</h3>
      <div class="report-ranks">${rows}</div>
    </section>`;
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
  if (report.session_avg_ms >= 30 * 60000) tags.push({ label: '深度观看', text: `平均每次看 ${formatDuration(report.session_avg_ms)}` });
  if (report.new_room_count >= (report.kind === 'year' ? 15 : 5)) tags.push({ label: '探索新主播', text: `${scope}新看了 ${report.new_room_count} 位主播` });
  return tags.slice(0, 3);
}

function renderSummary(report) {
  const scope = report.kind === 'year' ? '这一年' : '这个月';
  const tags = buildHighlights(report);
  const parts = [
    `${scope}，你在 ${report.platforms.length || 0} 个平台共观看 ${formatDuration(report.total_ms)}，${report.active_days} 天有观看。`,
  ];
  if (report.companion) {
    parts.push(`陪伴最久的是「${report.companion.user_name || `房间 ${report.companion.room_id}`}」，最早在 ${report.companion.first_day} 看过。`);
  }
  if (report.top_rooms?.[0]) {
    parts.push(`最常看的是「${report.top_rooms[0].user_name || `房间 ${report.top_rooms[0].room_id}`}」。`);
  }
  return `
    <section class="report-section report-summary">
      <h3 class="report-heading">${report.kind === 'year' ? '年度关键词' : '本月关键词'}</h3>
      ${
        tags.length
          ? `<div class="report-tags">${tags
              .map(
                (tag) => `
              <span class="report-tag"><strong>${escapeHtml(tag.label)}</strong><small>${escapeHtml(tag.text)}</small></span>`,
              )
              .join('')}</div>`
          : ''
      }
      <p class="report-summary-text">${escapeHtml(parts.join(''))}</p>
      <p class="report-empty-note">时段、分区与单次观看数据从本版本开始记录。</p>
    </section>`;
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
}
