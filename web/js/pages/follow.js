// 关注页：本地关注列表、标签与平台筛选、特别关注。
import { api } from '../api.js';
import { icon, PLATFORM_META, platformIcon } from '../icons.js';
import {
  allFollowTags,
  applyTheme,
  followKey,
  followTagsOf,
  loadFollow,
  loadFollowTags,
  loadLogin,
  recentVisitCounts,
  removeFollow,
  saveFollowTags,
  state,
  updateFollow,
} from '../store.js';
import { importData } from '../sync/bundle.js';
import { refreshFollowStatus as pullFollowStatus } from '../follow-refresh.js';
import { IS_MOBILE } from '../platform.js';
import { avatarHtml, bindImageFallback, confirmDialog, emptyState, escapeHtml, loadMore, openMenu, openModal, promptDialog, saveJsonFile, toast } from '../ui.js';

/// 自动刷新防循环标记：仅本页触发的重建跳过自动刷新。
let skipAutoRefreshOnce = false;

function roomKeyOf(item) {
  return followKey(item.platform, item.room_id);
}

/// 新标签追加在表尾；空名与重名都拒绝。
function addTag(name) {
  const text = String(name || '').trim();
  if (!text) return false;
  const tags = loadFollowTags();
  if (tags.includes(text)) return false;
  saveFollowTags([...tags, text]);
  return true;
}

/// 删除标签只从全部分关注项里摘掉，关注本身保留。
function deleteTag(name) {
  saveFollowTags(loadFollowTags().filter((tag) => tag !== name));
  for (const item of loadFollow()) {
    const tags = followTagsOf(item);
    if (!tags.includes(name)) continue;
    updateFollow(item.platform, item.room_id, { tags: tags.filter((tag) => tag !== name) });
  }
}

function renameTag(from, to) {
  const text = String(to || '').trim();
  if (!text || text === from) return false;
  saveFollowTags([...loadFollowTags().filter((tag) => tag !== from), text]);
  for (const item of loadFollow()) {
    const tags = followTagsOf(item);
    if (!tags.includes(from)) continue;
    const next = [...new Set(tags.map((tag) => (tag === from ? text : tag)))];
    updateFollow(item.platform, item.room_id, { tags: next });
  }
  return true;
}

function mergeTag(from, into) {
  if (!into || into === from) return;
  saveFollowTags(loadFollowTags().filter((tag) => tag !== from));
  for (const item of loadFollow()) {
    const tags = followTagsOf(item);
    if (!tags.includes(from)) continue;
    const next = [...new Set(tags.filter((tag) => tag !== from).concat(into))];
    updateFollow(item.platform, item.room_id, { tags: next });
  }
}

export function renderFollow(ctx) {
  const page = document.createElement('section');
  page.className = 'follow-page';
  let follows = loadFollow();
  let tags = allFollowTags();
  let platforms = [...new Set(follows.map((item) => item.platform))];

  page.innerHTML = `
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
        <span class="follow-label">标签</span>
        <div class="follow-row" id="follow-tags" style="gap:8px"></div>
        <span class="follow-count" id="follow-count">${follows.length} 位主播</span>
      </div>
      <div class="follow-row">
        <div class="follow-mode" id="follow-mode">
          <button data-mode="status" class="${state.followFilter.mode === 'status' ? 'active' : ''}">${icon('check', 13)}按状态</button>
          <button data-mode="platform" class="${state.followFilter.mode === 'platform' ? 'active' : ''}">按平台</button>
        </div>
        <div class="follow-row" id="follow-filters" style="gap:8px"></div>
      </div>
    </div>
    </div>
    <div id="follow-body"></div>`;

  const tagsBox = page.querySelector('#follow-tags');
  const filtersBox = page.querySelector('#follow-filters');
  const body = page.querySelector('#follow-body');
  const searchInput = page.querySelector('#follow-search-input');

  function chip(label, active, onClick, count) {
    const button = document.createElement('button');
    button.className = `chip${active ? ' active' : ''}`;
    button.innerHTML = `${escapeHtml(label)}${count !== undefined ? ` <span class="muted">${count}</span>` : ''}`;
    button.addEventListener('click', onClick);
    return button;
  }

  function renderTags() {
    // 标签被删除后，筛选条件回落到「全部」。
    if (state.followFilter.tag !== 'all' && !tags.includes(state.followFilter.tag)) {
      state.followFilter.tag = 'all';
    }
    tagsBox.replaceChildren(
      chip('全部', state.followFilter.tag === 'all', () => {
        state.followFilter.tag = 'all';
        renderAll();
      }),
      ...tags.map((tag) =>
        chip(tag, state.followFilter.tag === tag, () => {
          state.followFilter.tag = tag;
          renderAll();
        })
      )
    );
  }

  function renderFilters() {
    // 「按状态 / 按平台」两个按钮要跟着 mode 变，否则点了看不出区别。
    for (const button of page.querySelectorAll('#follow-mode button')) {
      const active = button.dataset.mode === state.followFilter.mode;
      const label = button.dataset.mode === 'status' ? '按状态' : '按平台';
      button.classList.toggle('active', active);
      button.innerHTML = `${active ? icon('check', 13) : ''}${label}`;
    }
    filtersBox.replaceChildren();
    if (state.followFilter.mode === 'status') {
      for (const [key, label] of [['all', '全部'], ['live', '直播中'], ['offline', '未开播']]) {
        filtersBox.appendChild(
          chip(label, state.followFilter.status === key, () => {
            state.followFilter.status = key;
            renderAll();
          })
        );
      }
    } else {
      filtersBox.appendChild(
        chip('全部', state.followFilter.platform === 'all', () => {
          state.followFilter.platform = 'all';
          renderAll();
        })
      );
      for (const platform of platforms) {
        filtersBox.appendChild(
          chip(PLATFORM_META[platform]?.short || platform, state.followFilter.platform === platform, () => {
            state.followFilter.platform = platform;
            renderAll();
          })
        );
      }
    }
    // 搜索条件也显示在这一行，并带一个清除入口。
    const keyword = String(state.followFilter.keyword || '').trim();
    if (keyword) {
      const clear = chip(`搜索：${keyword}`, true, () => {
        state.followFilter.keyword = '';
        renderAll();
      });
      clear.classList.add('follow-search-chip');
      // icon() 返回 HTML 字符串，需用 innerHTML 写入。
      clear.insertAdjacentHTML('beforeend', icon('close', 12));
      filtersBox.appendChild(clear);
    }
  }

  /// 排序热度：近 N 天进房次数，整页只计算一次；0 表示用累计次数。
  let heatCache;
  let heatIsTotal = false;
  function heatFor(item) {
    if (heatCache === undefined) {
      const windowDays = Number(state.settings?.follow?.sortWindow ?? 7) || 0;
      heatIsTotal = windowDays <= 0;
      heatCache = heatIsTotal ? null : recentVisitCounts(windowDays);
    }
    if (heatIsTotal) return Number(item.clicks) || 0;
    return heatCache.get(roomKeyOf(item)) || 0;
  }

  /// 排序优先级：直播中 → 特别关注 → 进房次数 → 最近访问 → 昵称。
  function sortFollows(list) {
    return list.slice().sort((a, b) => {
      if (Boolean(a.live) !== Boolean(b.live)) return a.live ? -1 : 1;
      if (Boolean(a.starred) !== Boolean(b.starred)) return a.starred ? -1 : 1;
      const clicks = heatFor(b) - heatFor(a);
      if (clicks) return clicks;
      const visit = (Number(b.lastVisit) || 0) - (Number(a.lastVisit) || 0);
      if (visit) return visit;
      return String(a.user_name || '').localeCompare(String(b.user_name || ''), 'zh-CN');
    });
  }

  function filtered() {
    const keyword = String(state.followFilter.keyword || '').trim().toLowerCase();
    return sortFollows(follows.filter((item) => {
      if (state.followFilter.tag !== 'all' && !followTagsOf(item).includes(state.followFilter.tag)) return false;
      if (state.followFilter.mode === 'status') {
        if (state.followFilter.status === 'live' && !item.live) return false;
        if (state.followFilter.status === 'offline' && item.live) return false;
      } else if (state.followFilter.platform !== 'all' && item.platform !== state.followFilter.platform) {
        return false;
      }
      // 搜索走同一条筛选链，计数与最终结果一致。
      if (keyword) {
        const haystack = `${item.user_name || ''} ${item.title || ''} ${item.room_id || ''}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    }));
  }

  /// 右上角计数跟随当前筛选：全部 / 直播中 / 未开播 / 某平台 各自显示自己的数量。
  function updateCount(list) {
    const box = page.querySelector('#follow-count');
    if (!box) return;
    const filter = state.followFilter;
    let label = '位主播';
    if (filter.mode === 'status') {
      if (filter.status === 'live') label = '位直播中';
      else if (filter.status === 'offline') label = '位未开播';
    } else if (filter.platform !== 'all') {
      label = `位 · ${PLATFORM_META[filter.platform]?.short || filter.platform}`;
    }
    // 有搜索条件时额外说明这是搜出来的数量。
    const keyword = String(filter.keyword || '').trim();
    box.textContent = keyword ? `${list.length} 位 · 搜索「${keyword}」` : `${list.length} ${label}`;
  }

  // 分页：首屏只画「关注每页数量」那么多，滚到底或点按钮再续。
  let shownCount = 0;
  function pageSize() {
    return Math.max(20, Number(state.settings.follow?.pageSize) || 200);
  }

  /// 卡片上的标签：最多显示两个，其余合并成 +N。
  function tagsText(item) {
    const list = followTagsOf(item);
    if (!list.length) return '';
    const shown = list.slice(0, 2).join(' · ');
    return list.length > 2 ? `${shown} +${list.length - 2}` : shown;
  }

  function renderCards(reset = true) {
    const list = filtered();
    if (reset || !shownCount) shownCount = pageSize();
    updateCount(list);
    if (!follows.length) {
      body.replaceChildren(
        emptyState({
          iconName: 'follow',
          title: '还没有关注的主播',
          text: '进入任意直播间，点一下关注；关注的主播会出现在这里，支持按平台和标签整理。',
          actionLabel: '去首页发现主播',
          onAction: () => ctx.go('home'),
        })
      );
      return;
    }
    if (!list.length) {
      // 搜索没命中要说清楚是「没搜到」，而不是笼统的「没符合条件」。
      const keyword = String(state.followFilter.keyword || '').trim();
      body.replaceChildren(
        keyword
          ? emptyState({
              iconName: 'search',
              title: '没有找到匹配的主播',
              text: `关注列表里没有包含「${keyword}」的主播，换个关键词试试，或清除搜索条件查看全部。`,
              actionLabel: '清除搜索条件',
              onAction: () => {
                state.followFilter.keyword = '';
                renderAll();
              },
              compact: true,
            })
          : emptyState({
              iconName: 'filter',
              title: '没有符合条件的主播',
              text: '换一个标签或筛选条件试试。',
              compact: true,
            })
      );
      return;
    }
    const grid = document.createElement('div');
    grid.className = state.followView === 'grid' ? 'follow-grid' : 'follow-list-view';
    // 手机竖屏一行两张卡，62px 头像会把卡片撑得很高，小一号才匀称。
    const gridAvatar = IS_MOBILE ? 46 : 62;
    for (const item of list.slice(0, shownCount)) {
      const card = document.createElement('article');
      card.className = 'follow-card';
      card.tabIndex = 0;
      const tagLabel = tagsText(item);
      card.innerHTML = `
        <span class="card-platform">${platformIcon(item.platform, 17)}</span>
        ${avatarHtml(item.user_name, item.avatar || item.cover, state.followView === 'grid' ? gridAvatar : 44)}
        <div class="follow-text">
          <div class="follow-name">${escapeHtml(item.user_name || '未知主播')}</div>
          <div class="follow-meta">
            <span class="follow-status${item.live ? ' live' : ''}">${item.live ? '直播中' : '未开播'}</span>
            <span>·</span>
            <span>${escapeHtml(PLATFORM_META[item.platform]?.short || item.platform)}</span>
            ${tagLabel ? `<span>·</span><span class="follow-tags">${escapeHtml(tagLabel)}</span>` : ''}
          </div>
        </div>
        <div class="follow-actions">
          <button class="star-btn${item.starred ? ' active' : ''}" title="${item.starred ? '取消特别关注' : '设为特别关注'}" aria-pressed="${Boolean(item.starred)}">${icon('star', 16)}</button>
          <button class="remove-btn" title="取消关注">${icon('userMinus', 16)}</button>
        </div>`;
      card.addEventListener('click', () => ctx.openRoom(item.platform, item.room_id));
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') ctx.openRoom(item.platform, item.room_id);
      });
      card.querySelector('.star-btn').addEventListener('click', (event) => {
        event.stopPropagation();
        const starred = !item.starred;
        updateFollow(item.platform, item.room_id, { starred });
        reloadFollows();
        toast(starred ? `已把「${item.user_name}」设为特别关注` : '已取消特别关注', 'success');
      });
      card.querySelector('.remove-btn').addEventListener('click', async (event) => {
        event.stopPropagation();
        const ok = await confirmDialog({
          title: '取消关注',
          text: `确定不再关注「${item.user_name}」吗？`,
          okLabel: '取消关注',
          danger: true,
        });
        if (!ok) return;
        removeFollow(item.platform, item.room_id);
        reloadFollows();
        toast('已取消关注');
      });
      grid.appendChild(card);
    }
    body.replaceChildren(grid);
    bindImageFallback(grid);
    if (shownCount < list.length) {
      const more = loadMore(`加载更多（还有 ${list.length - shownCount} 位）`);
      more.addEventListener('click', showMore);
      body.appendChild(more);
    }
  }

  function showMore() {
    const total = filtered().length;
    if (shownCount >= total) return;
    shownCount += pageSize();
    renderCards(false);
  }

  // 滚到底自动续页：一页 200 位时基本用不到按钮。
  const scrollView = document.getElementById('view');
  const onFollowScroll = () => {
    if (!scrollView) return;
    if (scrollView.scrollTop + scrollView.clientHeight > scrollView.scrollHeight - 420) showMore();
  };
  scrollView?.addEventListener('scroll', onFollowScroll, { passive: true });

  function refresh() {
    // 改标签、取消关注这类操作之后的自我重建，不算「用户进入页面」。
    skipAutoRefreshOnce = true;
    ctx.go('follow');
  }

  /// 数据变了就地重画：标签管理与多选浮层开着时不能被整页重建关掉。
  function reloadFollows() {
    follows = loadFollow();
    tags = allFollowTags();
    platforms = [...new Set(follows.map((item) => item.platform))];
    renderAll();
  }

  function renderAll() {
    renderTags();
    renderFilters();
    renderCards();
  }

  page.querySelectorAll('#follow-mode button').forEach((button) => {
    button.addEventListener('click', () => {
      state.followFilter.mode = button.dataset.mode;
      renderAll();
    });
  });

  page.querySelector('#follow-view').addEventListener('click', () => {
    state.followView = state.followView === 'grid' ? 'list' : 'grid';
    const button = page.querySelector('#follow-view');
    button.innerHTML = icon(state.followView === 'grid' ? 'gridView' : 'list', 18);
    renderCards();
  });
  page.querySelector('#follow-view').innerHTML = icon(state.followView === 'grid' ? 'gridView' : 'list', 18);

  /// 执行搜索：写入筛选条件并重渲染，然后清空输入框。
  function submitSearch() {
    const keyword = String(searchInput.value || '').trim();
    state.followFilter.keyword = keyword;
    searchInput.value = '';
    renderAll();
  }

  page.querySelector('#follow-search-go').addEventListener('click', submitSearch);
  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitSearch();
    }
  });

  // ------------------------------------------------------------ 标签管理

  /// 把关注多选地归到某个标签：勾选即属于，取消即移除。
  function openTagPicker(tag, after) {
    const body = document.createElement('div');
    body.className = 'tag-picker';
    body.innerHTML = `
      <input class="tag-picker-search" type="text" autocomplete="off" placeholder="搜索主播昵称" />
      <div class="tag-picker-list"></div>`;
    const input = body.querySelector('.tag-picker-search');
    const list = body.querySelector('.tag-picker-list');
    const selected = new Set(follows.filter((item) => followTagsOf(item).includes(tag)).map(roomKeyOf));
    let keyword = '';

    function paint() {
      list.replaceChildren();
      for (const item of follows) {
        const name = item.user_name || '未知主播';
        if (keyword && !name.toLowerCase().includes(keyword)) continue;
        const row = document.createElement('label');
        row.className = 'tag-picker-row';
        row.innerHTML = `
          <input type="checkbox"${selected.has(roomKeyOf(item)) ? ' checked' : ''} />
          <span class="tag-picker-name">${escapeHtml(name)}</span>
          <span class="tag-picker-platform">${escapeHtml(PLATFORM_META[item.platform]?.short || item.platform)}</span>`;
        row.querySelector('input').addEventListener('change', (event) => {
          if (event.target.checked) selected.add(roomKeyOf(item));
          else selected.delete(roomKeyOf(item));
        });
        list.appendChild(row);
      }
      if (!list.children.length) {
        const empty = document.createElement('p');
        empty.className = 'tag-picker-empty';
        empty.textContent = follows.length ? '没有匹配的主播' : '还没有关注的主播';
        list.appendChild(empty);
      }
    }

    input.addEventListener('input', () => {
      keyword = String(input.value || '').trim().toLowerCase();
      paint();
    });
    paint();
    openModal({
      title: `添加关注到「${tag}」`,
      subtitle: '勾选的主播归到这个标签，也可以同时属于其他标签',
      width: 430,
      body,
      actions: [
        { label: '取消' },
        {
          label: '保存',
          kind: 'primary',
          onClick: () => {
            for (const item of follows) {
              const tagsOfItem = followTagsOf(item);
              const has = tagsOfItem.includes(tag);
              const want = selected.has(roomKeyOf(item));
              if (has === want) continue;
              updateFollow(item.platform, item.room_id, {
                tags: want ? [...tagsOfItem, tag] : tagsOfItem.filter((name) => name !== tag),
              });
            }
            reloadFollows();
            after?.();
            toast('标签已更新', 'success');
          },
        },
      ],
    });
  }

  /// 合并：把当前标签的所有主播并到另一个标签，当前标签随之消失。
  function openTagMerge(from, others, after) {
    const body = document.createElement('div');
    body.className = 'tag-picker';
    const modal = openModal({ title: `把「${from}」合并到…`, width: 380, body });
    for (const name of others) {
      const row = document.createElement('button');
      row.className = 'tag-picker-row tag-picker-option';
      row.innerHTML = `<span class="tag-picker-name">${escapeHtml(name)}</span>
        <span class="tag-picker-platform">${follows.filter((item) => followTagsOf(item).includes(name)).length} 个关注</span>`;
      row.addEventListener('click', () => {
        mergeTag(from, name);
        reloadFollows();
        after?.();
        modal.close();
        toast(`已合并到「${name}」`, 'success');
      });
      body.appendChild(row);
    }
  }

  function openTagManager() {
    const body = document.createElement('div');
    body.className = 'tag-manager';
    openModal({ title: '标签管理', subtitle: '一个主播可以同时属于多个标签', width: 480, body });

    function paint() {
      body.replaceChildren();
      const add = document.createElement('button');
      add.className = 'tag-manager-add';
      add.innerHTML = `${icon('plus', 18)}<span>添加标签</span>`;
      add.addEventListener('click', async () => {
        const name = await promptDialog({
          title: '添加标签',
          text: '给关注的主播建一个分组，同一主播可以归到多个标签。',
          placeholder: '例如：游戏、歌势、朋友',
          value: '',
        });
        if (name === null) return;
        if (!addTag(name)) {
          toast('标签名不能为空或已存在', 'error');
          return;
        }
        reloadFollows();
        paint();
      });
      body.appendChild(add);

      if (!tags.length) {
        const empty = document.createElement('p');
        empty.className = 'tag-manager-empty';
        empty.textContent = '还没有标签，先添加一个。';
        body.appendChild(empty);
        return;
      }

      for (const tag of tags) {
        const count = follows.filter((item) => followTagsOf(item).includes(tag)).length;
        const row = document.createElement('div');
        row.className = 'tag-manager-row';
        row.innerHTML = `
          <span class="tag-manager-icon">${icon('tag', 17)}</span>
          <span class="tag-manager-text"><b>${escapeHtml(tag)}</b><span>${count} 个关注</span></span>
          <button class="icon-btn tag-manager-more" title="更多">${icon('more', 18)}</button>`;
        row.querySelector('.tag-manager-more').addEventListener('click', (event) => {
          event.stopPropagation();
          const others = tags.filter((name) => name !== tag);
          const items = [
            { label: '添加关注', icon: 'plus', onClick: () => openTagPicker(tag, paint) },
            {
              label: '重命名',
              icon: 'tag',
              onClick: async () => {
                const next = await promptDialog({
                  title: '重命名标签',
                  text: `把「${tag}」改成新的名字。`,
                  placeholder: '新标签名',
                  value: tag,
                });
                if (next === null) return;
                if (!renameTag(tag, next)) {
                  toast('新名字不能为空或与原名相同', 'error');
                  return;
                }
                reloadFollows();
                paint();
              },
            },
            {
              label: '合并到其他标签',
              icon: 'route',
              onClick: () => {
                if (!others.length) {
                  toast('没有其他标签可合并');
                  return;
                }
                openTagMerge(tag, others, paint);
              },
            },
            { separator: true },
            {
              label: '删除标签',
              icon: 'close',
              onClick: async () => {
                const ok = await confirmDialog({
                  title: '删除标签',
                  text: `「${tag}」会从所有主播身上移除，关注本身不受影响。`,
                  okLabel: '删除',
                  danger: true,
                });
                if (!ok) return;
                deleteTag(tag);
                reloadFollows();
                paint();
                toast('已删除标签');
              },
            },
          ];
          openMenu(event.currentTarget, items);
        });
        row.addEventListener('click', () => openTagPicker(tag, paint));
        body.appendChild(row);
      }
    }
    paint();
  }

  page.querySelector('#follow-tag-manage').addEventListener('click', () => openTagManager());

  page.querySelector('#follow-more').addEventListener('click', (event) => {
    openMenu(event.currentTarget, [
      { label: '导出关注列表', icon: 'download', onClick: () => exportFollow() },
      { label: '导入关注列表', icon: 'upload', onClick: () => importFollow(refresh) },
      { separator: true },
      {
        label: '清空关注列表',
        icon: 'close',
        onClick: async () => {
          if (!follows.length) return;
          const ok = await confirmDialog({ title: '清空关注', text: '会删除本机保存的全部关注记录，确定吗？', okLabel: '清空', danger: true });
          if (!ok) return;
          localStorage.removeItem('simple-live.follow.v2');
          ctx.go('follow');
          toast('已清空关注列表');
        },
      },
    ]);
  });

  let alive = true;
  let refreshing = false;
  /// 统一刷新入口：页内按钮、下拉、进入页面与启动时刷新都走这里。
  /// silent 只跳过完成提示，按钮旋转与完成后的就地更新照旧。
  async function refreshFollowStatus({ silent = false } = {}) {
    if (refreshing) return;
    if (!loadFollow().length) {
      if (!silent) toast('还没有关注的主播');
      return;
    }
    refreshing = true;
    const button = page.querySelector('#follow-refresh');
    button?.classList.add('is-loading');
    try {
      await pullFollowStatus();
    } finally {
      refreshing = false;
      if (alive) button?.classList.remove('is-loading');
    }
    if (alive && !silent) toast('关注直播状态已刷新', 'success');
  }

  page.querySelector('#follow-refresh').addEventListener('click', () => refreshFollowStatus());
  // 下拉刷新与页内按钮是同一件事：重新拉一遍主播的直播状态。
  ctx.setPullRefresh(refreshFollowStatus);
  ctx.setFollowRefresh(refreshFollowStatus);

  // 刷新完成由事件驱动：就地换数据，不整页重建，滚动位置与筛选条件都不动。
  const onFollowUpdated = () => {
    if (!alive) return;
    follows = loadFollow();
    tags = allFollowTags();
    renderCards(false);
  };
  window.addEventListener('simple-live:follow-updated', onFollowUpdated);

  // 顶栏吸顶：哨兵离开视口时补分隔阴影。
  const sticky = page.querySelector('#follow-sticky');
  const sentinel = page.querySelector('#follow-sentinel');
  let stickyObserver = null;
  if (sticky && sentinel && typeof IntersectionObserver === 'function') {
    stickyObserver = new IntersectionObserver(
      (entries) => {
        sticky.classList.toggle('is-stuck', !entries[0].isIntersecting);
      },
      { threshold: 0 }
    );
    stickyObserver.observe(sentinel);
  }

  document.getElementById('view').appendChild(page);
  renderAll();
  // 开启「进入页面自动刷新」时自动拉一次，默认关闭。
  const skipAutoRefresh = skipAutoRefreshOnce;
  skipAutoRefreshOnce = false;
  if (state.settings.follow?.autoRefresh && follows.length && !skipAutoRefresh) {
    // 放到下一帧再发请求：页面已经挂上，用户能先看到列表和刷新图标转起来。
    requestAnimationFrame(() => {
      if (alive) refreshFollowStatus({ silent: true });
    });
  }
  return () => {
    alive = false;
    ctx.setPullRefresh(null);
    ctx.setFollowRefresh(null);
    window.removeEventListener('simple-live:follow-updated', onFollowUpdated);
    stickyObserver?.disconnect();
    scrollView?.removeEventListener('scroll', onFollowScroll);
  };
}

async function exportFollow() {
  // 只导出关注列表：设置、观看记录与登录 Cookie 走设置页的完整备份，
  // 这里夹带的话，文件一分享出去账号就跟着走了。
  const data = {
    version: 1,
    exportedAt: new Date().toISOString(),
    follows: loadFollow(),
  };
  const filename = `starveil-follows-${new Date().toISOString().slice(0, 10)}.json`;
  const saved = await saveJsonFile(filename, data);
  if (saved.ok) toast(saved.where ? `已导出到 ${saved.where}` : '已导出关注列表', 'success');
}

function importFollow(after) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      // 走 importData，与设置页导入同一条路；两种导出格式都支持。
      const summary = importData(data);
      for (const platform of summary.accounts || []) {
        const login = loadLogin(platform);
        if (login?.cookie) await api.setCookie(platform, login.cookie).catch(() => {});
      }
      applyTheme();
      const parts = [`关注 ${summary.follows} 个`];
      if (summary.history) parts.push(`记录 ${summary.history} 条`);
      if (summary.accounts?.length) parts.push(`${summary.accounts.length} 个平台登录`);
      toast(`导入完成：${parts.join('，')}`, 'success');
      after?.();
    } catch (error) {
      toast(`导入失败：${error?.message || error}`, 'error');
    }
  });
  input.click();
}
