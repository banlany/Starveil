// 关注页筛选：平台与标签面板、直播状态分段，筛选条件的读写与已选项汇总。
import { state } from '../../data/store/index.js';
import { createSegGroup, filterPanel } from '../../ui/controls/index.js';
import { escapeHtml } from '../../ui/components/index.js';
import { icon, PLATFORM_META } from '../../ui/icons.js';

/// 在顶栏的标签行与状态下挂上筛选控件；选项由页面数据同步进来。
/// onFilterChange 只重画列表，onReset 要连筛选行一起重画（清掉搜索词后那枚标记也得收走）。
export function createFollowFilters({ tagsBox, filtersBox, countBox, onFilterChange, onReset }) {
  // 筛选面板只建一次：面板开着时点选要重画列表，触发器不能跟着重建。
  const tagFilter = filterPanel({
    label: '筛选平台与标签',
    placeholder: '全部',
    groups: [],
    onChange: (value) => {
      state.followFilter.platforms = value.platform || [];
      state.followFilter.tags = value.tag || [];
      onFilterChange();
    },
  });
  tagsBox.replaceChildren(tagFilter);

  /// 平台与标签两组：平台只列关注里出现过的，标签来自标签表；失效的旧筛选值一并丢掉。
  function syncFilter({ tags, platforms }) {
    state.followFilter.tags = state.followFilter.tags.filter((tag) => tags.includes(tag));
    state.followFilter.platforms = state.followFilter.platforms.filter((platform) => platforms.includes(platform));
    tagFilter.update([
      {
        key: 'platform',
        label: '平台',
        items: platforms.map((platform) => ({ value: platform, label: PLATFORM_META[platform]?.short || platform })),
        selected: state.followFilter.platforms,
      },
      {
        key: 'tag',
        label: '标签',
        items: tags.map((tag) => ({ value: tag, label: tag })),
        selected: state.followFilter.tags,
      },
    ]);
  }

  function renderFilters() {
    filtersBox.replaceChildren(
      createSegGroup({
        label: '直播状态',
        active: state.followFilter.status,
        items: [
          { value: 'all', label: '全部' },
          { value: 'live', label: '直播中' },
          { value: 'offline', label: '未开播' },
          { value: 'unknown', label: '未确认' },
        ],
        onPick: (value) => {
          state.followFilter.status = value;
          onFilterChange();
        },
      })
    );
    // 搜索条件作为独立的一项显示，并带一个清除入口。
    const keyword = String(state.followFilter.keyword || '').trim();
    if (keyword) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'seg-item active follow-search-chip';
      clear.innerHTML = `<span>搜索：${escapeHtml(keyword)}</span>${icon('close', 12)}`;
      clear.addEventListener('click', () => {
        state.followFilter.keyword = '';
        onReset();
      });
      filtersBox.appendChild(clear);
    }
  }

  /// 右上角计数跟随当前筛选：全部 / 直播中 / 未开播 / 某平台 各自显示自己的数量。
  function updateCount(list) {
    if (!countBox) return;
    const filter = state.followFilter;
    let label = '位主播';
    if (filter.status === 'live') label = '位直播中';
    else if (filter.status === 'offline') label = '位未开播';
    else if (filter.status === 'unknown') label = '位未确认';
    else if (filter.platforms.length || filter.tags.length) label = '位 · 已筛选';
    // 有搜索条件时额外说明这是搜出来的数量。
    const keyword = String(filter.keyword || '').trim();
    countBox.textContent = keyword ? `${list.length} 位 · 搜索「${keyword}」` : `${list.length} ${label}`;
  }

  return { syncFilter, renderFilters, updateCount };
}
