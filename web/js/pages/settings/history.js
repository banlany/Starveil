import {
  formatCount,
  statsView,
  clearHistory,
  clearStats,
  HISTORY_LIMIT,
  STATS_RANGES,
  state,
  icon,
  addEnterClass,
  avatarHtml,
  bindImageFallback,
  buttonHtml,
  confirmDialog,
  createEmptyState,
  escapeHtml,
  createRoomGrid,
  createLoadMore,
  formatWatchTime,
  appendSection,
} from './shared.js';
import { filterPanel, createSegGroup } from '../../ui/controls/index.js';

export function paintHistory(content, ctx) {
  // 观看记录页两个视图：原始记录与统计，共用同一份数据源。
  let view = 'records';
  let range = 'week';
  let shown = 120;
  // 统计视图的设备筛选；空数组表示全部设备。
  let deviceIds = [];

  const paint = ({ animate = true } = {}) => {
    statsSerial += 1;
    content.innerHTML = '';
    // 顶栏：视图切换在左，清空入口在右。列表可能很长，清空固定在顶部。
    const toolbar = document.createElement('div');
    toolbar.className = 'history-toolbar';
    toolbar.appendChild(
      createSegGroup({
        label: '观看视图',
        active: view,
        items: [
          { value: 'records', label: '观看记录' },
          { value: 'stats', label: '统计' },
        ],
        onPick: (next) => {
          view = next;
          paint();
        },
      })
    );
    content.appendChild(toolbar);
    if (view === 'stats') paintStats(toolbar);
    else paintRecords(toolbar);
    if (!animate) return;
    // 重放动画 class 以重新触发过渡。
    content.classList.remove('pane-in');
    void content.offsetWidth;
    addEnterClass(content, 'pane-in');
  };

  function paintRecords(toolbar) {
    // 重新渲染前清掉上一次画的内容，避免叠加。
    while (content.childElementCount > 1) content.lastElementChild.remove();
    toolbar.querySelector('.history-actions')?.remove();
    if (!state.history.length) {
      appendSection(
        content,
        '观看记录',
        createEmptyState({ iconName: 'history', title: '还没有观看记录', text: '打开一个直播间后，这里会按时间倒序保留最近的记录。', actionLabel: '去首页看看', onAction: () => ctx.go('home') })
      );
      return;
    }
    const actions = document.createElement('div');
    actions.className = 'history-actions';
    actions.innerHTML = `${buttonHtml({ label: '清空观看记录', variant: 'ghost', small: true, danger: true, icon: 'close', iconSize: 15 })}`;
    actions.querySelector('button').addEventListener('click', async () => {
      if (!state.history.length) return;
      const ok = await confirmDialog({ title: '清空观看记录', text: '只会删除本机记录，不影响平台账号。', okLabel: '清空', danger: true });
      if (!ok) return;
      clearHistory();
      paint();
    });
    toolbar.appendChild(actions);
    const pageItems = state.history.slice(0, shown);
    const grid = createRoomGrid(
      pageItems.map((item) => ({ ...item, live: true })),
      { onOpen: (room) => ctx.openRoom(room.platform, room.room_id), className: 'history-grid' }
    );
    appendSection(content, `观看记录（${state.history.length} 条）`, grid);
    if (shown < state.history.length) {
      const more = createLoadMore(`加载更多（还有 ${state.history.length - shown} 条）`);
      more.addEventListener('click', () => {
        shown += 120;
        paintRecords(toolbar);
      });
      content.appendChild(more);
    }
    const note = document.createElement('div');
    note.className = 'search-hint history-note';
    note.innerHTML = `最多保留最近 <strong>${HISTORY_LIMIT}</strong> 条，超出后最早的一条退出`;
    content.appendChild(note);
  }

  // 设备筛选面板只建一次：点选设备时重画统计内容，触发器不跟着重建。
  let deviceFilter = null;
  // 当前这次渲染的容器：换时间范围会整块重画，回调必须画到新容器里。
  let statsHost = null;
  // 重画或连续切换筛选时只采纳最后一次统计结果。
  let statsSerial = 0;

  function paintStats(toolbar) {
    const box = document.createElement('div');
    box.className = 'history-stats';
    content.appendChild(box);
    statsHost = { toolbar, box };
    drawStats(toolbar, box);
  }

  async function drawStats(toolbar, box) {
    const serial = ++statsSerial;
    toolbar.querySelector('.history-actions')?.remove();
    box.replaceChildren();
    const data = await statsView(range, deviceIds);
    if (serial !== statsSerial) return;
    // 统计被清空后，筛选项里已经不存在的设备要收回来。
    deviceIds = data.deviceIds;
    const devices = data.devices;
    if (data.rooms.length) {
      const actions = document.createElement('div');
      actions.className = 'history-actions';
      actions.innerHTML = `${buttonHtml({ label: '清空统计', variant: 'ghost', small: true, danger: true, icon: 'close', iconSize: 15 })}`;
      actions.querySelector('button').addEventListener('click', async () => {
        const ok = await confirmDialog({ title: '清空观看统计', text: '时长与次数会一起清掉，观看记录不受影响。', okLabel: '清空', danger: true });
        if (!ok) return;
        await clearStats();
        paint();
      });
      toolbar.appendChild(actions);
    }
    // 时间范围与设备筛选合成一组：两者一起决定下面统计的口径。
    const filters = document.createElement('div');
    filters.className = 'history-filters';
    filters.appendChild(
      createSegGroup({
        label: '统计范围',
        active: range,
        items: STATS_RANGES.map((item) => ({ value: item.value, label: item.label })),
        onPick: (next) => {
          range = next;
          paint();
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
          if (statsHost) drawStats(statsHost.toolbar, statsHost.box);
        },
      });
    }
    filters.appendChild(deviceFilter);
    appendSection(box, '统计范围', filters);
    deviceFilter.update([
      {
        key: 'device',
        label: '设备',
        items: devices.map((item) => ({ value: item.id, label: item.name })),
        selected: deviceIds,
      },
    ]);

    if (!data.rooms.length) {
      appendSection(
        box,
        '统计总览',
        createEmptyState({
          iconName: 'timer',
          title: '这个时间段还没有观看数据',
          text: '统计只累计真正在播的时长，挂着不动不会计数。换个时间范围看看，或者先去一个直播间。',
          actionLabel: '去首页看看',
          onAction: () => ctx.go('home'),
        })
      );
      return;
    }

    const summary = document.createElement('div');
    summary.className = 'stats-summary';
    summary.innerHTML = `
      <div class="stats-card"><span>总时长</span><strong>${formatWatchTime(data.totalMs)}</strong></div>
      <div class="stats-card"><span>观看次数</span><strong>${formatCount(data.totalVisits)} 次</strong></div>
      <div class="stats-card"><span>主播数</span><strong>${data.rooms.length} 位</strong></div>
      <div class="stats-card"><span>日均</span><strong>${formatWatchTime(data.activeDays ? data.totalMs / data.activeDays : 0)}</strong></div>`;
    appendSection(box, '统计总览', summary);
    const note = document.createElement('div');
    note.className = 'search-hint history-note';
    note.innerHTML = `按有观看的 <strong>${data.activeDays}</strong> 天计算日均`;
    box.appendChild(note);

    const maxMs = data.rooms[0]?.ms || 1;
    const list = document.createElement('div');
    list.className = 'stats-list';
    for (const [index, item] of data.rooms.slice(0, 60).entries()) {
      const row = document.createElement('button');
      row.className = 'stats-row';
      const ratio = Math.max(3, Math.round((item.ms / maxMs) * 100));
      row.innerHTML = `
        <span class="stats-rank">${index + 1}</span>
        ${avatarHtml(item.user_name || '未知主播', item.cover, 34)}
        <span class="stats-main">
          <b title="${escapeHtml(item.user_name || '未知主播')}">${escapeHtml(item.user_name || '未知主播')}</b>
          <span class="stats-bar"><i style="width:${ratio}%"></i></span>
        </span>
        <span class="stats-value"><b>${formatWatchTime(item.ms)}</b><small>${item.visits} 次</small></span>`;
      row.addEventListener('click', () => ctx.openRoom(item.platform, item.room_id));
      list.appendChild(row);
    }
    appendSection(box, `主播排行（${data.rooms.length} 位）`, list);
    bindImageFallback(list);
    const tip = document.createElement('div');
    tip.className = 'search-hint history-note';
    tip.textContent = '点任意主播可直接进入直播间';
    box.appendChild(tip);
  }

  // 首次进来不额外淡入：页面本身已经有入场动画，叠两层反而显得慢。
  paint({ animate: false });
}
