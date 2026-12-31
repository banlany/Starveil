// 聊天区的关注页签与全屏关注列表弹窗。
import { PLATFORM_META, icon } from '../../ui/icons.js';
import { followStatusOf, loadFollow } from '../../data/store/index.js';
import { followSorter, followSorterSync } from '../../cards/follow-sort.js';
import { refreshFollowStatus } from '../../cards/follow-refresh.js';
import { motionDelay } from '../../core/motion.js';
import { avatarHtml, bindImageFallback, buttonHtml, escapeHtml, openModal, showToast } from '../../ui/components/index.js';

// 请求很快返回时也让箭头转够一圈，点击有可感知的反馈。
const SPIN_MIN_MS = 360;

export function registerChatFollow(S) {
  // 同一列表容器连续重画时只采纳最后一次排序结果。
  const followSerials = new WeakMap();
  /// 刷新关注直播状态。target 是列表容器；弹窗里的列表用它自己的重画函数。
  async function refreshRoomFollowStatus(target = S.chatPane, repaint) {
    if (S.session.followRefreshing || !loadFollow().length) return;
    S.session.followRefreshing = true;
    const button = target.querySelector('#chat-follow-refresh');
    const startedAt = performance.now();
    button?.classList.add('is-loading');
    let result = null;
    try {
      result = await refreshFollowStatus();
    } catch (error) {
      showToast(`刷新失败：${error}`, 'error');
      return;
    } finally {
      S.session.followRefreshing = false;
      const remain = motionDelay(SPIN_MIN_MS) - (performance.now() - startedAt);
      if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain));
      button?.classList.remove('is-loading');
    }
    if (result?.failed > 0) showToast(`${result.failed} 个主播未确认直播状态`, 'error');
    // 聊天区的列表跟着页签走；弹窗里的只在还开着时重画。
    if (target === S.chatPane) {
      if (S.session.tab === 'follow') S.renderChatTab();
    } else if (target.isConnected) {
      repaint?.();
    }
    showToast('关注直播状态已刷新', 'success');
  }
  /// 关注列表：只列确认在直播的关注，排序与关注页一致。
  /// options.onPick 用于弹窗里点卡片：先关弹窗再进房间。
  function renderChatFollow(target = S.chatPane, options = {}) {
    const serial = (followSerials.get(target) || 0) + 1;
    followSerials.set(target, serial);
    let painted = '';
    const paint = (sortFollows) => {
      const all = loadFollow();
      const follows = sortFollows(all.filter((item) => followStatusOf(item) === 'live'));
      const unknown = all.some((item) => followStatusOf(item) === 'unknown');
      // 异步排序结果与当前一致时不重建节点，卡片不闪、悬停与焦点也不丢。
      const signature = `${follows.map((item) => `${item.platform}:${item.room_id}`).join(',')}|${all.length}|${unknown}`;
      if (signature === painted && target.querySelector('.chat-follow-toolbar')) return;
      painted = signature;
      target.replaceChildren();
      const toolbar = document.createElement('div');
      toolbar.className = 'chat-follow-toolbar';
      toolbar.innerHTML = `<span>${follows.length} 位正在直播</span>${buttonHtml({ label: '刷新状态', small: true, nav: true, icon: 'refresh', iconSize: 13, id: 'chat-follow-refresh' })}`;
      toolbar.querySelector('#chat-follow-refresh').addEventListener('click', () => refreshRoomFollowStatus(target, () => renderChatFollow(target, options)));
      target.appendChild(toolbar);
      if (!follows.length) {
        const text = !all.length
          ? '你还没有关注其他主播'
          : unknown
            ? '关注的主播状态还没确认，点「刷新状态」获取'
            : '关注的主播都还没开播';
        target.appendChild(S.placeholder(text, 'follow'));
        return;
      }
      const grid = document.createElement('div');
      grid.className = 'chat-follow-grid';
      for (const item of follows) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'chat-follow-card';
        card.innerHTML = `
          ${avatarHtml(item.user_name, item.avatar || item.cover, 38)}
          <span class="chat-follow-info">
            <b title="${escapeHtml(item.user_name || '未知主播')}">${escapeHtml(item.user_name || '未知主播')}</b>
            <small><i class="chat-follow-dot live"></i>${escapeHtml(PLATFORM_META[item.platform]?.short || item.platform)}</small>
          </span>`;
        card.addEventListener('click', () => {
          if (options.onPick) options.onPick(item);
          else S.ctx.openRoom(item.platform, item.room_id);
        });
        grid.appendChild(card);
      }
      target.appendChild(grid);
      bindImageFallback(grid);
    };
    // 先用上次的观看指数同步画出，页签点击与横滑预览都不会出现空白帧。
    paint(followSorterSync());
    followSorter().then((sortFollows) => {
      if (serial !== followSerials.get(target) || !target.isConnected) return;
      paint(sortFollows);
    });
  }
  /// 顶栏关注按钮：非全屏切到聊天区的关注页签，全屏用弹窗居中显示。
  function openFollowList() {
    if (S.isPlayerFullscreen()) {
      const body = document.createElement('div');
      body.className = 'room-follow-modal';
      const modal = openModal({ title: '关注列表', subtitle: '正在直播', width: 460, body });
      renderChatFollow(body, {
        onPick: (item) => {
          modal.close();
          S.ctx.openRoom(item.platform, item.room_id);
        },
      });
      return;
    }
    S.setChatCollapsed(false);
    S.setChatTab('follow');
  }

  Object.assign(S, { refreshRoomFollowStatus, renderChatFollow, openFollowList });
}
