// 关注页顶栏：刷新、标签管理、搜索、布局切换与更多菜单的入口与交互。
import { state } from '../../data/store/index.js';
import { confirmDialog, openMenu, showToast } from '../../ui/components/index.js';
import { icon } from '../../ui/icons.js';
import { openTagManager } from './tag-manager.js';
import { exportFollow, importFollow } from './transfer.js';

/// 顶栏与工具栏的静态结构。首屏关注数只用于初始文案，之后由筛选汇总更新。
export function followToolbarHtml(followCount) {
  return `
    <div class="follow-sticky-sentinel" id="follow-sentinel" aria-hidden="true"></div>
    <div class="follow-sticky" id="follow-sticky">
    <header class="follow-header">
      <div class="header-left">
        <button class="icon-btn" id="follow-refresh" title="刷新直播状态">${icon('refresh', 19)}</button>
        <button class="icon-btn" id="follow-tag-manage" title="标签管理">${icon('tag', 19)}</button>
      </div>
      <div class="follow-search">
        <input id="follow-search-input" type="text" autocomplete="off" spellcheck="false" placeholder="按主播昵称搜索关注" />
        <button class="follow-search-go" id="follow-search-go" title="搜索">${icon('search', 17)}</button>
      </div>
      <div class="header-right">
        <button class="icon-btn" id="follow-view" title="切换布局">${icon('gridView', 18)}</button>
        <button class="icon-btn" id="follow-more" title="更多">${icon('more', 19)}</button>
      </div>
    </header>
    <div class="follow-toolbar">
      <div class="follow-row">
        <span class="follow-label">筛选</span>
        <div class="follow-tag-filter" id="follow-tags"></div>
        <span class="follow-count" id="follow-count">${followCount} 位主播</span>
      </div>
      <div class="follow-row">
        <span class="follow-label">状态</span>
        <div class="follow-filters" id="follow-filters"></div>
      </div>
    </div>
    </div>`;
}

/// 绑定顶栏交互：刷新开播状态、标签管理、布局切换、搜索与更多菜单。
/// 这些动作最终落到页面数据或整页重建上，所以由入口以回调传进来。
export function initFollowToolbar(
  page,
  { ctx, getFollows, onReload, onRefreshStatus, onSearch, onViewChange, onPageRefresh }
) {
  const viewButton = page.querySelector('#follow-view');
  viewButton.addEventListener('click', () => {
    state.followView = state.followView === 'grid' ? 'list' : 'grid';
    viewButton.innerHTML = icon(state.followView === 'grid' ? 'gridView' : 'list', 18);
    onViewChange();
  });
  viewButton.innerHTML = icon(state.followView === 'grid' ? 'gridView' : 'list', 18);

  const searchInput = page.querySelector('#follow-search-input');

  /// 执行搜索：写入筛选条件并重渲染，然后清空输入框。
  function submitSearch() {
    const keyword = String(searchInput.value || '').trim();
    state.followFilter.keyword = keyword;
    searchInput.value = '';
    onSearch();
  }

  page.querySelector('#follow-search-go').addEventListener('click', submitSearch);
  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitSearch();
    }
  });

  // 标签管理的会话对象：读到的是本页当前的关注列表，改完由本页重画。
  const tagHost = { list: getFollows, reload: onReload };
  page.querySelector('#follow-tag-manage').addEventListener('click', () => openTagManager(tagHost));

  page.querySelector('#follow-more').addEventListener('click', (event) => {
    openMenu(event.currentTarget, [
      { label: '导出关注列表', icon: 'download', onClick: () => exportFollow() },
      { label: '导入关注列表', icon: 'upload', onClick: () => importFollow(onPageRefresh) },
      { separator: true },
      {
        label: '清空关注列表',
        icon: 'close',
        onClick: async () => {
          if (!getFollows().length) return;
          const ok = await confirmDialog({ title: '清空关注', text: '会删除本机保存的全部关注记录，确定吗？', okLabel: '清空', danger: true });
          if (!ok) return;
          localStorage.removeItem('simple-live.follow.v2');
          ctx.go('follow');
          showToast('已清空关注列表');
        },
      },
    ]);
  });

  page.querySelector('#follow-refresh').addEventListener('click', () => onRefreshStatus());
}
