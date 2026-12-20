import {
  api,
  ACCOUNT_PLATFORMS,
  clearLogin,
  loadLogin,
  loginHealth,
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
import { checkAllAccounts, resetAccountNotice, testAccount } from '../../app/account-health.js';

function formatExpiry(expiresAt) {
  const date = new Date(expiresAt);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function paintAccount(content, ctx) {
  const alive = () => content.isConnected && (!content.dataset.key || content.dataset.key === 'account');
  // 只比较会影响展示的字段，检测时间变化不触发重绘。
  const snapshot = () =>
    ACCOUNT_PLATFORMS.map((platform) => {
      const login = loadLogin(platform);
      return login ? JSON.stringify({ ...login, checkedAt: undefined }) : '';
    }).join('\n');

  const paint = () => {
    content.innerHTML = '';
    const intro = document.createElement('div');
    intro.className = 'tool-card';
    intro.innerHTML = `
      <p>登录后可以使用账号 Cookie 获取更高画质，并让取流带上登录态。Cookie 只保存在本机 WebView 存储中，不会上传。</p>
      <div class="pill-note">${icon('info', 16)}<div>各平台按可用方式提供扫码、内嵌登录窗口与 Cookie 登录：扫码优先，内嵌窗口登录完成后会自动读取并保存，不需要手动复制 Cookie。登录过期或失效时会提醒，也可以随时点「检测登录」校验。</div></div>`;
    appendSection(content, '登录说明', intro);

    const rows = ACCOUNT_PLATFORMS.map((platform) => {
      const login = loadLogin(platform);
      return {
        platform,
        login,
        health: loginHealth(login),
        canLogin: loginMethods(platform).length > 0,
      };
    });

    const alerts = rows.filter(({ health }) => health.state === 'expired' || health.state === 'expiring');
    if (alerts.length) {
      const expired = alerts.some(({ health }) => health.state === 'expired');
      const text = alerts
        .map(({ platform, health }) => {
          const name = PLATFORM_META[platform].name;
          return health.state === 'expired'
            ? `${name}登录已过期`
            : `${name}登录将在 ${health.daysLeft} 天后过期`;
        })
        .join('；');
      const note = document.createElement('div');
      note.className = `pill-note ${expired ? 'error' : 'warn'}`;
      note.innerHTML = `${icon('info', 16)}<div>${escapeHtml(text)}，请重新登录。</div>`;
      appendSection(content, '登录状态', note);
    }

    const group = document.createElement('div');
    group.className = 'settings-group';
    for (const entry of rows) {
      const { platform, login, health, canLogin } = entry;
      const row = document.createElement('div');
      row.className = 'setting-row account-row';
      const logged = Boolean(login?.cookie);
      const isBili = platform === 'bilibili';
      let subtitle;
      if (logged) {
        const identity = isBili
          ? `${login.name || 'B 站用户'}${login.uid ? ` · UID ${login.uid}` : ''}`
          : `${login.name || '已登录'} · Cookie ${String(login.cookie).length} 字符`;
        let status = '';
        if (health.state === 'expired') {
          status = health.reason === 'invalid' ? '登录已失效' : '登录已过期';
        } else if (health.state === 'expiring') {
          status = `${formatExpiry(health.expiresAt)} 过期`;
        } else if (health.expiresAt) {
          status = `有效期至 ${formatExpiry(health.expiresAt)}`;
        }
        subtitle = status ? `${identity} · ${status}` : identity;
      } else {
        subtitle = canLogin ? `未登录 · 支持${loginMethodSummary(platform)}` : '暂不支持账号登录';
      }

      let actions;
      if (!logged) {
        actions = buttonHtml({ label: '登录', variant: 'primary', small: true, disabled: !canLogin, attrs: 'data-action="login"' });
      } else if (health.state === 'expired' || health.state === 'expiring') {
        actions =
          buttonHtml({ label: '检测登录', variant: 'ghost', small: true, attrs: 'data-action="test"' }) +
          buttonHtml({ label: '重新登录', variant: 'primary', small: true, attrs: 'data-action="relogin"' });
      } else {
        actions =
          buttonHtml({ label: '检测登录', variant: 'ghost', small: true, attrs: 'data-action="test"' }) +
          buttonHtml({ label: '退出登录', variant: 'ghost', small: true, attrs: 'data-action="logout"' });
      }

      row.innerHTML = `
        <span class="row-avatar">${
          logged && isBili && login.avatar
            ? avatarHtml(login.name, login.avatar, 30)
            : `<img class="platform-img" src="assets/${platformAsset(platform)}.png" width="28" height="28" alt="" />`
        }</span>
        <div class="setting-info"><div class="setting-title">${escapeHtml(PLATFORM_META[platform].name)}</div><div class="setting-desc">${escapeHtml(subtitle)}</div></div>
        <div class="login-row-actions">${actions}</div>`;

      const repaint = () => {
        if (alive()) paint();
      };
      const testButton = row.querySelector('[data-action="test"]');
      testButton?.addEventListener('click', async () => {
        if (testButton.disabled) return;
        testButton.disabled = true;
        testButton.textContent = '检测中…';
        try {
          await testAccount(platform);
        } finally {
          repaint();
        }
      });
      row.querySelector('[data-action="login"]')?.addEventListener('click', () => openAccountLogin(platform, repaint));
      row.querySelector('[data-action="relogin"]')?.addEventListener('click', () => openAccountLogin(platform, repaint));
      row.querySelector('[data-action="logout"]')?.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: '退出登录',
          text: `确定清除本机保存的${PLATFORM_META[platform].name}登录状态吗？`,
          okLabel: '退出登录',
          danger: true,
        });
        if (!ok) return;
        clearLogin(platform);
        resetAccountNotice(platform);
        await api.clearCookie(platform).catch(() => {});
        showToast(`已退出${PLATFORM_META[platform].name}`, 'success');
        repaint();
      });
      group.appendChild(row);
    }
    appendSection(content, '平台登录', group);
  };

  paint();
  // 打开页面时静默校验一次登录态，状态有变化再重绘，避免打断正在进行的点击。
  if (ACCOUNT_PLATFORMS.some((platform) => loadLogin(platform)?.cookie)) {
    const before = snapshot();
    checkAllAccounts({ notify: false })
      .then(() => {
        if (alive() && snapshot() !== before) paint();
      })
      .catch(() => {});
  }
}
