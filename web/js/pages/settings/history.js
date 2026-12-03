import {
  api,
  formatCount,
  formatOnline,
  listFonts,
  timeAgo,
  roomUrl,
  aggregateStats,
  applySkin,
  applyTheme,
  currentAccentValue,
  currentSkin,
  clearHistory,
  clearLogin,
  clearStats,
  collectAccounts,
  HISTORY_LIMIT,
  STATS_RANGES,
  getSetting,
  loadFollow,
  loadLogin,
  loadSearchHistory,
  loadStats,
  resetSettings,
  saveLogin,
  setAccent,
  setOverride,
  setSetting,
  skinAccentValue,
  state,
  icon,
  PLATFORM_META,
  platformAsset,
  SKINS,
  accentForMode,
  skinAccents,
  skinAllowsAccent,
  skinAllowsFont,
  skinAllowsOverrides,
  skinModes,
  DEFAULT_SKIN_ID,
  OVERRIDE_GROUPS,
  formatOverride,
  addEnterClass,
  installSkinPack,
  removeSkinPack,
  templatePack,
  buildBundle,
  bundleScope,
  importData,
  DANMAKU_PRESETS,
  FPS_OPTIONS,
  PERF_OPTIONS,
  RENDERER_OPTIONS,
  BUFFER_PRESETS,
  IS_MOBILE,
  openFontPicker,
  fontLabelOf,
  avatarHtml,
  bindImageFallback,
  confirmDialog,
  emptyState,
  escapeHtml,
  openMenu,
  openModal,
  promptDialog,
  roomGrid,
  saveJsonFile,
  toast,
  loadMore,
  FALLBACK_VERSION,
  PROJECT_REPO,
  REFERENCE_REPO,
  PERF_MAP,
  RENDERER_MAP,
  FPS_MAP,
  SETTINGS_GROUPS,
  SECTION_PARENT,
  DETAIL_TITLES,
  LICENSE_UPSTREAM,
  LICENSE_LIBS,
  presetMap,
  presetRow,
  segmented,
  formatBytes,
  normalizeHex,
  formatWatchTime,
  bundleScopeNote,
  pickJsonFile,
  describeImport,
  describeBundleContents,
  applyImport,
  webdavUrl,
} from './shared.js';

export function paintHistory(content, ctx) {
  // 观看记录页两个视图：原始记录与统计，共用同一份数据源。
  let view = 'records';
  let range = 'week';
  let shown = 120;

  const paint = ({ animate = true } = {}) => {
    content.innerHTML = '';
    content.appendChild(
      segmented(
        [
          ['records', '观看记录'],
          ['stats', '统计'],
        ],
        view,
        (next) => {
          view = next;
          paint();
        }
      )
    );
    if (view === 'stats') paintStats();
    else paintRecords();
    if (!animate) return;
    // 重放动画 class 以重新触发过渡。
    content.classList.remove('pane-in');
    void content.offsetWidth;
    addEnterClass(content, 'pane-in');
  };

  function paintRecords() {
    // 重新渲染前清掉上一次画的内容，避免叠加。
    while (content.childElementCount > 1) content.lastElementChild.remove();
    const head = document.createElement('div');
    head.className = 'history-actions';
    head.innerHTML = `<button class="btn small ghost">${icon('close', 15)} 清空记录</button>`;
    head.querySelector('button').addEventListener('click', async () => {
      if (!state.history.length) return;
      const ok = await confirmDialog({ title: '清空观看记录', text: '只会删除本机记录，不影响平台账号。', okLabel: '清空', danger: true });
      if (!ok) return;
      clearHistory();
      paint();
    });
    if (!state.history.length) {
      content.appendChild(
        emptyState({ iconName: 'history', title: '还没有观看记录', text: '打开一个直播间后，这里会按时间倒序保留最近的记录。', actionLabel: '去首页看看', onAction: () => ctx.go('home') })
      );
      return;
    }
    content.appendChild(head);
    const hint = document.createElement('div');
    hint.className = 'search-hint';
    hint.innerHTML = `共 <strong>${state.history.length}</strong> 条记录，最多保留最近 ${HISTORY_LIMIT} 条`;
    content.appendChild(hint);
    const pageItems = state.history.slice(0, shown);
    const grid = roomGrid(
      pageItems.map((item) => ({ ...item, live: true })),
      { onOpen: (room) => ctx.openRoom(room.platform, room.room_id), className: 'history-grid' }
    );
    content.appendChild(grid);
    if (shown < state.history.length) {
      const more = loadMore(`加载更多（还有 ${state.history.length - shown} 条）`);
      more.addEventListener('click', () => {
        shown += 120;
        paintRecords();
      });
      content.appendChild(more);
    }
  }

  function paintStats() {
    const data = aggregateStats(range);
    content.appendChild(
      segmented(
        STATS_RANGES.map((item) => [item.value, item.label]),
        range,
        (next) => {
          range = next;
          paint();
        }
      )
    );

    if (!data.rooms.length) {
      content.appendChild(
        emptyState({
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
    content.appendChild(summary);

    const note = document.createElement('div');
    note.className = 'search-hint';
    note.innerHTML = `按有观看的 <strong>${data.activeDays}</strong> 天计算日均；点任意主播可直接进入直播间`;
    content.appendChild(note);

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
    content.appendChild(list);
    bindImageFallback(list);

    const actions = document.createElement('div');
    actions.className = 'history-actions';
    actions.innerHTML = `<button class="btn small ghost">${icon('close', 15)} 清空统计</button>`;
    actions.querySelector('button').addEventListener('click', async () => {
      const ok = await confirmDialog({ title: '清空观看统计', text: '时长与次数会一起清掉，观看记录不受影响。', okLabel: '清空', danger: true });
      if (!ok) return;
      clearStats();
      paint();
    });
    content.appendChild(actions);
  }

  // 首次进来不额外淡入：页面本身已经有入场动画，叠两层反而显得慢。
  paint({ animate: false });
}

/// 分段控件：设置页里「记录/统计」「本周/本月…」都用它，样式见 pages.css 的 .segmented。
