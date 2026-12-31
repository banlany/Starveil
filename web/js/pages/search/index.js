// 搜索页：搜索框、平台选项卡与结果容器；分组渲染交给 rooms / anchors，历史交给 recent。
import { api, ALL_PLATFORMS } from '../../data/api/index.js';
import { addSearchHistory, state } from '../../data/store/index.js';
import { icon, PLATFORM_META } from '../../ui/icons.js';
import { createEmptyState, createRoomGrid, escapeHtml, openMenu, showToast } from '../../ui/components/index.js';
import { fitSkeletons, skeletonGrid } from '../../ui/skeleton.js';
import { debounce } from '../../core/debounce.js';
import { anchorGrid, runAnchorSearch } from './anchors.js';
import { paintRecent } from './recent.js';
import { runRoomSearch } from './rooms.js';
import { createGroupTitle, paintSearchFailure, paintSearchHint, showLoadingAfter } from './shared.js';

function isUrlLike(text) {
  return /^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/|$)/i.test(text.trim());
}

function isRoomId(text) {
  return /^[A-Za-z0-9_-]{3,32}$/.test(text.trim()) && !/^\d{1,2}$/.test(text.trim());
}

export function renderSearch(ctx, params = {}) {
  let searchType = state.search.mode || 'room';
  // 没选平台就是「全部」：同时搜所有平台的直播间与主播。
  let searchPlatform = state.search.platform || 'all';
  const page = document.createElement('section');
  page.className = 'search-page';
  page.innerHTML = `
    <div class="search-top">
      <div class="search-row">
        <button class="icon-btn search-back" title="返回">${icon('back', 19)}</button>
        <div class="search-bar">
          <button class="search-type" id="search-type"></button>
          <input id="search-input" type="text" autocomplete="off" spellcheck="false" placeholder="搜索直播间，或粘贴直播链接" />
        </div>
        <button class="icon-btn search-submit" title="搜索">${icon('search', 19)}</button>
      </div>
      <div class="search-tabs">${['all', ...ALL_PLATFORMS].map((platform) => tabHtml(platform, searchPlatform)).join('')}</div>
    </div>
    <div class="search-body" id="search-body"></div>`;
  const input = page.querySelector('#search-input');
  const body = page.querySelector('#search-body');
  const typeButton = page.querySelector('#search-type');

  function updateTypeUi() {
    const all = searchPlatform === 'all';
    // 全部平台时房间与主播一起搜，模式按钮没有意义。
    typeButton.hidden = all;
    typeButton.disabled = all;
    typeButton.innerHTML = `${searchType === 'anchor' ? '主播' : '房间'} ${icon('chevronDown', 14)}`;
    input.placeholder = all
      ? '搜索直播间、主播，或粘贴直播链接'
      : searchType === 'anchor'
        ? '输入主播昵称或主播 ID'
        : '搜索直播间，或粘贴直播链接';
    state.search.mode = searchType;
  }
  updateTypeUi();

  page.querySelector('.search-back').addEventListener('click', () => ctx.back());
  page.querySelector('.search-submit').addEventListener('click', () => submit());
  typeButton.addEventListener('click', (event) => {
    openMenu(event.currentTarget, [
      {
        label: '房间',
        active: searchType === 'room',
        onClick: () => {
          searchType = 'room';
          updateTypeUi();
          const value = input.value.trim();
          if (value) scheduleSearch(value);
          else {
            cancelSearchLater();
            renderIdle();
          }
        },
      },
      {
        label: '主播',
        active: searchType === 'anchor',
        onClick: () => {
          searchType = 'anchor';
          updateTypeUi();
          const value = input.value.trim();
          if (value) scheduleSearch(value);
          else {
            cancelSearchLater();
            renderIdle();
          }
        },
      },
    ], { align: 'start', gap: 12 });
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });

  page.querySelectorAll('.search-tabs .nav-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const platform = tab.dataset.platform;
      // selectPlatform 会清空 state.search.keyword，先记下当前关键词。
      const keyword = activeKeyword;
      if (platform === 'all') {
        searchPlatform = 'all';
        state.search.platform = 'all';
      } else {
        if (!ctx.selectPlatform(platform, { silent: true })) return;
        searchPlatform = platform;
        state.search.platform = platform;
      }
      updateTypeUi();
      page.querySelectorAll('.search-tabs .nav-tab').forEach((item) => {
        item.classList.toggle('active', item.dataset.platform === platform);
      });
      if (keyword) scheduleSearch(keyword);
      else {
        cancelSearchLater();
        renderIdle();
      }
    });
  });

  // 请求序号：仅采用最后一次请求的结果。
  let searchSeq = 0;
  // 连续切平台时 state.search.keyword 会被平台切换清空，这里记着最后一次提交的关键词。
  let activeKeyword = state.search.keyword || '';

  // 平台 / 类型连续切换只发起最后一次请求；旧请求立即作废，结果回来前保留原列表。
  const searchLater = debounce((keyword) => {
    if (ctx.route() !== 'search') return;
    void runSearch(keyword);
  }, 120);

  function scheduleSearch(keyword) {
    activeKeyword = keyword;
    searchSeq += 1;
    searchLater(keyword);
  }

  function searchNow(keyword) {
    activeKeyword = keyword;
    searchLater.cancel();
    return runSearch(keyword);
  }

  function cancelSearchLater() {
    searchLater.cancel();
    searchSeq += 1;
  }

  /// 结果是否还该落地：请求被后一次覆盖，或已经离开搜索页，都直接丢弃。
  const alive = (seq) => seq === searchSeq && ctx.route() === 'search';

  /// 结果区上下文：分组渲染器只认这份，页面状态与请求序号留在本文件。
  const view = {
    body,
    isAlive: alive,
    openRoom: (platform, roomId) => ctx.openRoom(platform, roomId),
    rerun: (keyword) => searchNow(keyword),
  };

  function renderIdle() {
    body.innerHTML = '';
    paintRecent(body, {
      onPick: (keyword) => {
        input.value = keyword;
        searchNow(keyword);
      },
      onCleared: renderIdle,
    });
    const tips = document.createElement('div');
    tips.className = 'pill-note';
    const all = searchPlatform === 'all';
    tips.innerHTML = all
      ? `${icon('info', 16)}<div>未选平台时同时搜索所有平台的 <b>直播间</b> 与 <b>主播</b>；也可以粘贴直播链接直达。</div>`
      : searchType === 'anchor'
        ? `${icon('info', 16)}<div>按 <b>主播昵称</b> 或 <b>主播 ID / UID</b> 搜索；结果会显示主播头像、直播间号和开播状态，点击即可进入直播间。</div>`
        : `${icon('info', 16)}<div>支持粘贴 <b>live.bilibili.com/房间号</b>、<b>douyu.com/房间号</b>、<b>huya.com/房间号</b>、<b>live.douyin.com/房间号</b>、<b>live.kuaishou.com/u/主播ID</b> 直达直播间；也可以直接输入房间标题搜索。</div>`;
    body.appendChild(tips);
    const empty = document.createElement('div');
    empty.className = 'search-empty';
    empty.appendChild(
      createEmptyState({
        iconName: 'search',
        title: all ? '搜索直播间、主播或链接' : searchType === 'anchor' ? '搜索主播吧' : '搜点什么吧',
        text: all
          ? '输入关键词会同时搜所有平台的直播间与主播，也可以直接粘贴直播间链接。'
          : searchType === 'anchor'
            ? '输入主播昵称或主播 ID，找到正在直播的主播。'
            : '搜索房间，或从剪贴板粘贴一条直播链接。',
        compact: true,
      })
    );
    body.appendChild(empty);
  }

  async function submit() {
    const value = input.value.trim();
    if (!value) {
      input.focus();
      return;
    }
    const all = searchPlatform === 'all';
    // 全部平台时房间与主播一起搜，模式按钮已隐藏。
    if (!all && searchType === 'anchor') {
      searchNow(value);
      return;
    }
    if (isUrlLike(value)) {
      try {
        const result = await api.resolveInput(state.platform, value);
        if (result?.is_short_link) {
          showToast('短链接需要先展开，请粘贴完整直播间地址。', 'error');
          return;
        }
        if (result?.platform && result?.room_id) {
          ctx.openRoom(result.platform, result.room_id);
          return;
        }
      } catch (error) {
        showToast(`链接解析失败：${error}`, 'error');
        return;
      }
    }
    const looksLikeRoomId =
      /^\d{3,}$/.test(value) ||
      (isRoomId(value) && value.length < 10 && !/[\u4e00-\u9fa5]/.test(value) && /^[A-Za-z]+\d+$|^\d+[A-Za-z]+$/.test(value));
    if (looksLikeRoomId) {
      // 房间号要带平台才直达；全部平台时只能靠链接识别。
      if (all) {
        showToast('搜索全部平台时无法用房间号直达，请先选平台或粘贴直播间链接');
        return;
      }
      ctx.openRoom(searchPlatform, value);
      return;
    }
    searchNow(value);
  }

  async function runSearch(keyword) {
    const seq = ++searchSeq;
    activeKeyword = keyword;
    state.search.keyword = keyword;
    addSearchHistory(keyword);
    input.value = keyword;
    if (searchPlatform === 'all') {
      await runAllSearch(keyword, seq);
      return;
    }
    if (searchType === 'anchor') {
      await runAnchorSearch(view, { keyword, seq });
      return;
    }
    await runRoomSearch(view, { platform: searchPlatform, keyword, seq });
  }

  /// 全部平台：并发搜每个平台的直播间与主播，结果分两段展示。
  async function runAllSearch(keyword, seq) {
    const cancelLoading = showLoadingAfter(body, () => {
      if (!alive(seq)) return;
      const skeleton = skeletonGrid(10);
      body.replaceChildren(skeleton);
      fitSkeletons(skeleton);
    });
    try {
      const parts = await Promise.all(
        ALL_PLATFORMS.map(async (platform) => {
          const [rooms, anchors] = await Promise.all([
            api.search(platform, keyword).catch(() => []),
            api.searchAnchors(platform, keyword).catch(() => []),
          ]);
          return {
            platform,
            rooms: (rooms || []).map((room) => ({ ...room, platform })),
            anchors: (anchors || []).map((anchor) => ({ ...anchor, platform })),
          };
        })
      );
      if (!alive(seq)) return;
      const anchors = parts.flatMap((part) => part.anchors);
      const rooms = parts.flatMap((part) => part.rooms);
      state.search.anchors = anchors;
      state.search.results = rooms;
      paintSearchHint(
        body,
        `搜索全部平台 <strong>${escapeHtml(keyword)}</strong> · 主播 ${anchors.length} 位 / 直播间 ${rooms.length} 个`
      );
      if (!anchors.length && !rooms.length) {
        body.appendChild(
          createEmptyState({
            iconName: 'search',
            title: '没有找到相关内容',
            text: '试试更短的关键词，或者选一个平台单独搜索。',
            compact: true,
          })
        );
        return;
      }
      if (anchors.length) {
        body.appendChild(createGroupTitle(`主播 ${anchors.length}`));
        body.appendChild(anchorGrid(anchors, { onOpen: view.openRoom }));
      }
      if (rooms.length) {
        body.appendChild(createGroupTitle(`直播间 ${rooms.length}`));
        body.appendChild(createRoomGrid(rooms, { showPlatform: true, onOpen: (item) => view.openRoom(item.platform, item.room_id) }));
      }
    } catch (error) {
      if (!alive(seq)) return;
      paintSearchFailure(body, '搜索失败', error, () => runSearch(keyword));
    } finally {
      cancelLoading();
    }
  }

  if (params.keyword) {
    input.value = params.keyword;
    searchNow(params.keyword);
  } else if (
    state.search.keyword &&
    (searchType === 'anchor' ? state.search.anchors.length : state.search.results.length)
  ) {
    input.value = state.search.keyword;
    searchNow(state.search.keyword);
  } else {
    renderIdle();
  }

  document.getElementById('view').appendChild(page);
  setTimeout(() => input.focus(), 60);
  return () => cancelSearchLater();
}

function tabHtml(platform, current) {
  const active = platform === current;
  const meta = PLATFORM_META[platform];
  const label = platform === 'all' ? '全部' : meta?.tab || meta?.name || platform;
  // 标签只放文字，与顶栏一致。
  return `<button class="nav-tab${active ? ' active' : ''}" data-platform="${platform}"><span>${escapeHtml(label)}</span></button>`;
}
