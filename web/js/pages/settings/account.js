import {
  ACCOUNT_PLATFORMS,
  api,
  clearLogin,
  loadLogin,
  icon,
  PLATFORM_META,
  platformAsset,
  avatarHtml,
  buttonHtml,
  confirmDialog,
  escapeHtml,
  showToast,
  appendSection,
} from './shared.js';
import { loginMethodSummary, openAccountLogin, loginMethods } from './account-login.js';

export function paintAccount(content, ctx) {
  const repaint = () => {
    content.innerHTML = '';
    paintAccount(content, ctx);
  };
  const intro = document.createElement('div');
  intro.className = 'tool-card';
  intro.innerHTML = `
    <p>登录后可以使用账号 Cookie 获取更高画质，并让取流带上登录态。Cookie 只保存在本机 WebView 存储中，不会上传。</p>
    <div class="pill-note">${icon('info', 16)}<div>哔哩哔哩、斗鱼、虎牙与快手支持扫码登录，五个平台都提供内嵌登录窗口与 Cookie 登录：内嵌窗口登录完成后会自动读取并保存，不需要手动复制 Cookie。虎牙登录后解锁 HDR / 原画等会员清晰度档位。</div></div>`;
  appendSection(content, '登录说明', intro);

  const rows = ACCOUNT_PLATFORMS.map((platform) => ({
    platform,
    login: loadLogin(platform),
    canLogin: loginMethods(platform).length > 0,
  }));

  const group = document.createElement('div');
  group.className = 'settings-group';
  for (const entry of rows) {
    const { platform, login } = entry;
    const row = document.createElement('div');
    row.className = 'setting-row';
    const logged = Boolean(login?.cookie);
    const isBili = platform === 'bilibili';
    const subtitle = logged
      ? isBili
        ? `${login.name || 'B 站用户'}${login.uid ? ` · UID ${login.uid}` : ''}`
        : `${login.name || '已登录'} · Cookie ${String(login.cookie).length} 字符`
      : entry.canLogin
        ? `未登录 · 支持${loginMethodSummary(platform)}`
        : '暂不支持账号登录';
    row.innerHTML = `
      <span class="row-avatar">${
        logged && isBili && login.avatar
          ? avatarHtml(login.name, login.avatar, 30)
          : `<img class="platform-img" src="assets/${platformAsset(platform)}.png" width="28" height="28" alt="" />`
      }</span>
      <div class="setting-info"><div class="setting-title">${escapeHtml(PLATFORM_META[platform].name)}</div><div class="setting-desc">${escapeHtml(subtitle)}</div></div>
      ${buttonHtml({ label: logged ? '退出登录' : '登录', variant: logged ? 'ghost' : 'primary', small: true, disabled: !entry.canLogin })}`;
    const button = row.querySelector('button');
    if (logged) {
      button.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: '退出登录',
          text: `确定清除本机保存的${PLATFORM_META[platform].name}登录状态吗？`,
          okLabel: '退出登录',
          danger: true,
        });
        if (!ok) return;
        clearLogin(platform);
        await api.clearCookie(platform).catch(() => {});
        showToast(`已退出${PLATFORM_META[platform].name}`, 'success');
        repaint();
      });
    } else if (entry.canLogin) {
      button.addEventListener('click', () => openAccountLogin(platform, repaint));
    }
    group.appendChild(row);
  }
  appendSection(content, '平台登录', group);

  // 已保存的 Cookie 按现行规则校验一次，失效的清掉，避免显示「已登录」却无法搜索。
  for (const { platform, login } of rows) {
    if (!login?.cookie) continue;
    api
      .loginStatus(platform, login.cookie)
      .then((user) => {
        if (user?.logged_in || loadLogin(platform)?.cookie !== login.cookie) return undefined;
        clearLogin(platform);
        return api.clearCookie(platform).catch(() => {});
      })
      .then(() => {
        if (loadLogin(platform)?.cookie === login.cookie || !content.isConnected) return;
        repaint();
      })
      .catch(() => {});
  }
}
