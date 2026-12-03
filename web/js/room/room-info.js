// 房间头部、信息统计与分享。
import { api, canonicalImage, formatOnline, roomUrl } from '../api.js';
import { icon, PLATFORM_META } from '../icons.js';
import { isFollowing, loadFollow, state, toggleFollow } from '../store.js';
import { avatarHtml, bindImageFallback, escapeHtml, promptDialog, toast } from '../ui.js';
import { platformBadge } from './format.js';

export function registerRoomInfo(S) {
  function audienceStat(platform, detail) {
    const viewers = Number(detail?.viewers) || 0;
    if (viewers > 0) return { label: '看过', value: viewers };
    const online = Number(detail?.online) || 0;
    const label = S.AUDIENCE_LABEL[platform];
    if (label && online > 0) return { label, value: online };
    return null;
  }
  function renderRoomHeader() {
    const detail = S.session.detail;
    if (!detail) return;
    S.$('room-title').textContent = detail.title || '(无标题)';
    const avatar = canonicalImage(detail.avatar || detail.cover);
    const cover = canonicalImage(detail.cover || detail.avatar);
    // 顶栏这一格：B 站给的是人气值，用火焰；抖音 / 快手的数字是在看人数，用人群。
    const onlineIcon = S.AUDIENCE_LABEL[S.session.platform] ? 'users' : 'flame';
    S.$('room-sub').innerHTML = `
      ${avatarHtml(detail.user_name, avatar, 22, 'avatar-mini')}
      <span class="name">${escapeHtml(detail.user_name || '未知主播')}</span>
      <span class="dot">·</span>
      <span class="area">${escapeHtml(detail.area || PLATFORM_META[S.session.platform]?.short || '直播')}</span>
      <span class="online">${icon(onlineIcon, 12)}${formatOnline(detail.online)}</span>`;
    S.$('chat-avatar').innerHTML = avatarHtml(detail.user_name, avatar, 42);
    bindImageFallback(S.page);
    S.$('chat-name').textContent = detail.user_name || '聊天';
    renderChatMeta();
    document.title = `${detail.title || '直播间'} · Starveil`;
    if (cover) {
      S.$('stage-bg').style.backgroundImage = `url("${cover}")`;
    }
  }
  function renderChatMeta() {
    const detail = S.session.detail;
    if (!detail) return;
    S.$('chat-meta').innerHTML =
      `${platformBadge(S.session.platform)}<span>${detail.live ? '直播中' : '未开播'}</span>`;
    renderChatStats();
  }
  function renderChatStats() {
    const detail = S.session.detail;
    if (!detail) return;
    const audience = audienceStat(S.session.platform, detail);
    const guards = Number(detail.guard_count) || Number(S.session.stats.guards) || 0;
    const fans = Number(S.session.stats.fans) || 0;
    const stat = (value, label, iconName, cls) =>
      `<span class="${cls}">${icon(iconName, 11)}${formatOnline(value)} ${label}</span>`;
    const bits = [];
    if (audience) bits.push(stat(audience.value, audience.label, 'users', 'stat-audience'));
    if (guards > 0) {
      const guardIcon = S.GUARD_ICON[S.session.platform] || 'anchor';
      bits.push(stat(guards, S.GUARD_LABEL[S.session.platform] || '大航海', guardIcon, 'stat-guard'));
    }
    if (fans > 0) bits.push(stat(fans, '钻粉', 'diamond', 'stat-fans'));
    S.$('chat-stats').innerHTML = bits.join('');
  }
  function applyRoomStats(stats, platform) {
    // B 路接的是别的房间，那些数字不属于当前房间。
    if (!stats || platform !== S.session.platform) return;
    for (const key of ['guards', 'fans']) {
      if (stats[key] == null) continue;
      const value = Number(stats[key]);
      if (Number.isFinite(value) && value >= 0) S.session.stats[key] = value;
    }
    renderChatStats();
  }
  function switchToNextRoom() {
    const others = loadFollow().filter(
      (item) =>
        item.live && !(item.platform === S.session.platform && String(item.room_id) === String(S.session.roomId))
    );
    if (!others.length) return false;
    // 同平台优先：跨平台会把主题色、弹幕源一起换掉，尽量少动。
    const next = others.find((item) => item.platform === S.session.platform) || others[0];
    toast('这个直播间已下播，正在切到下一个关注', 'info', 4000);
    S.ctx.openRoom(next.platform, next.room_id);
    return true;
  }
  async function refreshRoomInfo() {
    if (S.session.destroyed || document.hidden) return;
    try {
      const payload = await api.openRoom(S.session.platform, S.session.roomId);
      if (S.session.destroyed) return;
      const wasLive = S.session.detail?.live === true;
      S.session.detail = payload.detail;
      if (wasLive && !payload.detail.live && state.settings.live.autoSwitchNext) {
        switchToNextRoom();
        return;
      }
      if (payload.qualities?.length) {
        S.session.qualities = payload.qualities;
        // 平台中途下架了高档清晰度时，别让下标指到空档上。
        S.session.qualityIndex = Math.min(S.session.qualityIndex, S.session.qualities.length - 1);
      }
      renderRoomHeader();
      S.setQualityLabel();
    } catch {
      /* 刷新失败就保持原样，下一轮再试 */
    }
  }
  function renderFollowState() {
    S.session.follow = isFollowing(S.session.platform, S.session.roomId);
    for (const button of [S.$('room-follow'), S.$('footer-follow'), S.$('chat-follow')]) {
      button.classList.toggle('active', S.session.follow);
    }
    const mark = S.session.follow ? 'followFilled' : 'follow';
    S.$('room-follow').innerHTML = `${icon(mark, 16)}<span class="label">${S.session.follow ? '已关注' : '关注'}</span>`;
    S.$('chat-follow').innerHTML = icon(mark, 17);
    S.$('chat-follow').title = S.session.follow ? '取消关注' : '关注';
    S.$('footer-follow').innerHTML = `${icon(mark, 17)}<span>${S.session.follow ? '已关注' : '关注'}</span>`;
  }
  async function onFollowClick() {
    if (!S.session.detail) return;
    const room = {
      platform: S.session.platform,
      room_id: S.session.roomId,
      title: S.session.detail.title,
      user_name: S.session.detail.user_name,
      avatar: S.session.detail.avatar,
      cover: S.session.detail.cover,
      online: S.session.detail.online,
      live: S.session.detail.live,
      area: S.session.detail.area,
      url: S.session.detail.url,
    };
    const following = toggleFollow(room);
    S.session.follow = following;
    renderFollowState();
    toast(following ? '已关注，主播开播时可以在关注页找到' : '已取消关注', following ? 'success' : 'info');
  }
  async function onTagClick() {
    if (!S.session.detail) return;
    if (!isFollowing(S.session.platform, S.session.roomId)) {
      toast('先关注主播，才能设置标签');
      return;
    }
    const tag = await promptDialog({ title: '设置标签', text: '给这个主播一个分组标签。', placeholder: '例如：游戏、歌势', value: '默认' });
    if (tag === null) return;
    const list = loadFollow();
    const index = list.findIndex((item) => item.platform === S.session.platform && item.room_id === S.session.roomId);
    if (index >= 0) {
      list[index].tag = tag || '默认';
      localStorage.setItem('simple-live.follow.v2', JSON.stringify(list));
      toast('标签已更新', 'success');
    }
  }
  async function copyText(text, successMessage) {
    try {
      await api.copyText(text);
      toast(successMessage, 'success');
    } catch (error) {
      toast(`复制失败：${error}`, 'error');
    }
  }
  async function openExternal(url) {
    try {
      await api.openUrl(url);
    } catch (error) {
      toast(`打开失败：${error}`, 'error');
    }
  }
  function shareRoom() {
    copyText(S.session.detail?.url || roomUrl(S.session.platform, S.session.roomId), '直播间链接已复制');
  }
  function copyRoomLink() {
    copyText(S.session.detail?.url || roomUrl(S.session.platform, S.session.roomId), '直播间链接已复制');
  }
  async function copyStream() {
    const current = S.session.lines[S.session.lineIndex]?.url;
    if (!current) {
      toast('还没有取到直播流地址');
      return;
    }
    if (!S.session.audioOnly) {
      copyText(current, '直播流地址已复制');
      return;
    }
    try {
      const payload = await api.play(S.session.key, S.session.qualityIndex, {
        audioOnly: false,
        forceHttps: state.settings.player.forceHttps,
      });
      copyText(payload?.urls?.[0] || current, '直播流地址已复制');
    } catch {
      copyText(current, '直播流地址已复制（只有声音）');
    }
  }
  Object.assign(S, { audienceStat, renderRoomHeader, renderChatMeta, renderChatStats, applyRoomStats, switchToNextRoom, refreshRoomInfo, renderFollowState, onFollowClick, onTagClick, copyText, openExternal, shareRoom, copyRoomLink, copyStream });
}
