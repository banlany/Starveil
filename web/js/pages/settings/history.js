import {
  formatCount,
  statsView,
  clearHistory,
  clearStats,
  STATS_RANGES,
  state,
  avatarHtml,
  bindImageFallback,
  buttonHtml,
  confirmDialog,
  createEmptyState,
  escapeHtml,
  createRoomGrid,
  createLoadMore,
  formatWatchTime,
  PLATFORM_META,
} from './shared.js';
import { debounce } from '../../core/debounce.js';
import { filterPanel, createSegGroup } from '../../ui/controls/index.js';
import { reportPeriodLabel } from '../../report/period.js';
import { loadReleasedPeriods } from '../../report/service.js';

const RECORDS_STEP = 120;
const RANK_PREVIEW = 5;
const STATS_DEBOUNCE = 80;

/// 分区：小标题 + 内容，与报告页同一套风格；返回承载内容的区块。
function createSection(parent, title, meta = '') {
  const section = document.createElement('section');
  section.className = 'section-stack';
  const heading = document.createElement('h3');
  heading.className = 'section-heading';
  const label = document.createElement('span');
  label.textContent = title;
  heading.appendChild(label);
  if (meta) {
    const extra = document.createElement('span');
    extra.className = 'section-heading-meta';
    extra.textContent = meta;
    heading.appendChild(extra);
  }
  section.appendChild(heading);
  parent.appendChild(section);
  return section;
}

/// 空态装进块里，与其他分区保持同一外观。
function emptyBlock(section, options) {
  const card = document.createElement('div');
  card.className = 'section-card';
  card.appendChild(createEmptyState(options));
  section.appendChild(card);
  return card;
}

/// 观看报告入口：可看的年度与月报各一个快捷按钮，往期在报告页内切换。
function createReportEntry() {
  const box = document.createElement('section');
  box.className = 'section-stack history-report';
  box.hidden = true;
  return box;
}

async function fillReportEntry(box, ctx) {
  const { months, years } = await loadReleasedPeriods();
  if (!box.isConnected) return;
  const periods = [years[0], months[0]].filter(Boolean);
  if (!periods.length) return;
  box.innerHTML = `
    <h3 class="section-heading">观看报告</h3>
    <div class="section-card history-report-card">
      <p class="history-report-desc">按年与按月汇总观看时长、常看主播与观看习惯</p>
      <div class="history-report-actions">
        ${periods
          .map(
            (period) =>
              `<button type="button" class="history-report-btn" data-period="${escapeHtml(period)}">${escapeHtml(reportPeriodLabel(period))}</button>`,
          )
          .join('')}
      </div>
    </div>`;
  box.hidden = false;
  for (const button of box.querySelectorAll('.history-report-btn')) {
    button.addEventListener('click', () => ctx.go('report', { period: button.dataset.period }));
  }
}

export function paintHistory(content, ctx) {
  // 观看记录页两个视图：原始记录与统计，共用同一份数据源。
  let view = 'records';
  let range = 'week';
  let shown = RECORDS_STEP;
  // 统计视图的设备筛选；空数组表示全部设备。
  let deviceIds = [];
  // 重画或连续切换筛选时只采纳最后一次统计结果。
  let statsSeq = 0;
  let results = null;
  let deviceFilter = null;
  let recordsAction = null;
  let statsAction = null;

  // 顶栏常驻：切换视图与筛选只换下面的内容，不整页重画。
  const toolbar = document.createElement('div');
  toolbar.className = 'settings-view-toolbar';
  const actions = document.createElement('div');
  actions.className = 'settings-view-actions';
  toolbar.appendChild(
    createSegGroup({
      label: '观看视图',
      active: view,
      items: [
        { value: 'records', label: '观看记录' },
        { value: 'stats', label: '统计' },
      ],
      onPick: (next) => {
        if (next === view) return;
        view = next;
        renderView();
      },
    })
  );
  toolbar.appendChild(actions);
  const pane = document.createElement('div');
  pane.className = 'settings-view-pane';
  const reportEntry = createReportEntry();
  content.replaceChildren(reportEntry, toolbar, pane);
  void fillReportEntry(reportEntry, ctx);

  const scheduleStats = debounce(() => {
    void fetchStats();
  }, STATS_DEBOUNCE);

  /// 连点范围或设备时先作废旧请求，再合并成一次查询；结果回来前保留旧统计。
  function queueStats() {
    statsSeq += 1;
    scheduleStats();
  }

  function createActionButton(label, onClick) {
    const holder = document.createElement('div');
    holder.innerHTML = buttonHtml({ label, variant: 'ghost', small: true, danger: true, icon: 'close', iconSize: 15 });
    const button = holder.firstElementChild;
    button.addEventListener('click', onClick);
    return button;
  }

  function setAction(action) {
    if (action === 'records') {
      if (!recordsAction) {
        recordsAction = createActionButton('清空观看记录', async () => {
          if (!state.history.length) return;
          const ok = await confirmDialog({ title: '清空观看记录', text: '只会删除本机记录，不影响平台账号。', okLabel: '清空', danger: true });
          if (!ok) return;
          await clearHistory();
          renderView();
        });
      }
      if (actions.firstElementChild !== recordsAction) actions.replaceChildren(recordsAction);
      return;
    }
    if (action === 'stats') {
      if (!statsAction) {
        statsAction = createActionButton('清空统计', async () => {
          const ok = await confirmDialog({ title: '清空观看统计', text: '时长与次数会一起清掉，观看记录不受影响。', okLabel: '清空', danger: true });
          if (!ok) return;
          await clearStats();
          if (view !== 'stats') return;
          statsSeq += 1;
          scheduleStats.cancel();
          await fetchStats();
        });
      }
      if (actions.firstElementChild !== statsAction) actions.replaceChildren(statsAction);
      return;
    }
    if (actions.childElementCount) actions.replaceChildren();
  }

  function renderView() {
    statsSeq += 1;
    scheduleStats.cancel();
    results = null;
    setAction('');
    pane.replaceChildren();
    if (view === 'stats') renderStats();
    else renderRecords();
  }

  function renderRecords() {
    if (!state.history.length) {
      const section = createSection(pane, '观看记录');
      emptyBlock(section, {
        iconName: 'history',
        title: '还没有观看记录',
        text: '打开一个直播间后，这里会按时间倒序保留最近的记录。',
        actionLabel: '去首页看看',
        onAction: () => ctx.go('home'),
      });
      return;
    }
    setAction('records');
    const section = createSection(pane, '观看记录', `${formatCount(state.history.length)} 条`);
    const grid = createRoomGrid(
      state.history.slice(0, shown).map((item) => ({ ...item, live: true })),
      { onOpen: (room) => ctx.openRoom(room.platform, room.room_id), className: 'history-grid' }
    );
    section.appendChild(grid);
    if (shown >= state.history.length) return;
    const more = createLoadMore(`加载更多（还有 ${state.history.length - shown} 条）`);
    more.addEventListener('click', () => {
      // 追加而不是重画整份记录：已显示的封面不重新加载。
      const from = shown;
      shown = Math.min(shown + RECORDS_STEP, state.history.length);
      const added = createRoomGrid(
        state.history.slice(from, shown).map((item) => ({ ...item, live: true })),
        { onOpen: (room) => ctx.openRoom(room.platform, room.room_id), className: 'history-grid' }
      );
      while (added.firstChild) grid.appendChild(added.firstChild);
      const rest = state.history.length - shown;
      if (rest <= 0) more.remove();
      else more.querySelector('span').textContent = `加载更多（还有 ${rest} 条）`;
    });
    section.appendChild(more);
  }

  function renderStats() {
    const box = document.createElement('div');
    box.className = 'history-stats';
    const filterSection = createSection(box, '统计范围');
    const filterCard = document.createElement('div');
    filterCard.className = 'section-card history-filter-card';
    const filters = document.createElement('div');
    filters.className = 'history-filters';
    filters.appendChild(
      createSegGroup({
        label: '统计范围',
        active: range,
        items: STATS_RANGES.map((item) => ({ value: item.value, label: item.label })),
        onPick: (next) => {
          if (range === next) return;
          range = next;
          queueStats();
        },
      })
    );
    // 设备筛选：与关注页同一套多选面板，可同时看几台设备的合计。
    if (!deviceFilter) {
      deviceFilter = filterPanel({
        label: '筛选设备',
        placeholder: '全部设备',
        groups: [],
        onChange: (value) => {
          deviceIds = value.device || [];
          queueStats();
        },
      });
    }
    filters.appendChild(deviceFilter);
    filterCard.appendChild(filters);
    filterSection.appendChild(filterCard);
    results = document.createElement('div');
    results.className = 'history-results';
    box.appendChild(results);
    pane.replaceChildren(box);
    void fetchStats();
  }

  async function fetchStats() {
    const seq = ++statsSeq;
    const data = await statsView(range, deviceIds);
    if (seq !== statsSeq || view !== 'stats' || !content.isConnected) return;
    // 统计被清空后，筛选项里已经不存在的设备要收回来。
    deviceIds = data.deviceIds;
    deviceFilter?.update([
      {
        key: 'device',
        label: '设备',
        items: data.devices.map((item) => ({ value: item.id, label: item.name })),
        selected: deviceIds,
      },
    ]);
    setAction(data.rooms.length ? 'stats' : '');
    paintStatsResults(data);
  }

  function paintStatsResults(data) {
    if (!results) return;
    results.replaceChildren();
    if (!data.rooms.length) {
      const section = createSection(results, '统计总览');
      emptyBlock(section, {
        iconName: 'timer',
        title: '这个时间段还没有观看数据',
        text: '统计只累计真正在播的时长，挂着不动不会计数。换个时间范围看看，或者先去一个直播间。',
        actionLabel: '去首页看看',
        onAction: () => ctx.go('home'),
      });
      return;
    }

    const overview = createSection(results, '统计总览');
    const overviewCard = document.createElement('div');
    overviewCard.className = 'section-card history-overview';
    overviewCard.innerHTML = `
      <div class="stat-grid">
        <div class="stat-cell"><span>总观看时长</span><strong>${escapeHtml(formatWatchTime(data.totalMs))}</strong></div>
        <div class="stat-cell"><span>观看天数</span><strong>${data.activeDays} <small>天</small></strong></div>
        <div class="stat-cell"><span>日均时长</span><strong>${escapeHtml(formatWatchTime(data.activeDays ? data.totalMs / data.activeDays : 0))}</strong></div>
        <div class="stat-cell"><span>进房次数</span><strong>${escapeHtml(formatCount(data.totalVisits))} <small>次</small></strong></div>
      </div>
      <p class="history-note">日均按有观看的 ${data.activeDays} 天计算</p>`;
    overview.appendChild(overviewCard);

    const total = data.totalMs || 1;
    const maxMs = data.rooms[0]?.ms || 1;
    const rank = createSection(results, '主播排行', `${formatCount(data.rooms.length)} 位`);
    const rankCard = document.createElement('div');
    rankCard.className = 'section-card history-rank-card';
    const list = document.createElement('div');
    list.className = 'stats-list';
    rankCard.appendChild(list);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'history-rank-toggle';
    toggle.hidden = data.rooms.length <= RANK_PREVIEW;
    let expanded = false;
    const renderRank = () => {
      const visible = expanded ? data.rooms : data.rooms.slice(0, RANK_PREVIEW);
      list.replaceChildren();
      for (const item of visible) {
        const name = item.user_name || '未知主播';
        const ratio = Math.max(3, Math.round((item.ms / maxMs) * 100));
        const share = Math.round((item.ms / total) * 100);
        const platform = PLATFORM_META[item.platform]?.short || item.platform || '';
        const meta = [item.visits ? `${formatCount(item.visits)} 次进房` : '', platform].filter(Boolean).join(' · ');
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'rank-row stats-row';
        row.title = name;
        row.innerHTML = `
          ${avatarHtml(name, item.avatar || item.cover, 36)}
          <span class="rank-main">
            <span class="rank-head">
              <span class="rank-name"><span>${escapeHtml(name)}</span></span>
              <span class="rank-value">${escapeHtml(formatWatchTime(item.ms))} · ${share}%</span>
            </span>
            <span class="progress-track"><span class="progress-fill" style="width:${ratio}%"></span></span>
            ${meta ? `<span class="rank-meta">${escapeHtml(meta)}</span>` : ''}
          </span>`;
        row.addEventListener('click', () => ctx.openRoom(item.platform, item.room_id));
        list.appendChild(row);
      }
      toggle.textContent = expanded ? '收起' : '展开全部';
      bindImageFallback(list);
    };
    toggle.addEventListener('click', () => {
      expanded = !expanded;
      renderRank();
    });
    renderRank();
    rankCard.appendChild(toggle);
    const tip = document.createElement('p');
    tip.className = 'history-tip';
    tip.textContent = '点任意主播可直接进入直播间';
    rankCard.appendChild(tip);
    rank.appendChild(rankCard);
  }

  renderView();
}
