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

export function paintAccount(content, ctx) {
  const repaint = () => {
    content.innerHTML = '';
    paintAccount(content, ctx);
  };
  const intro = document.createElement('div');
  intro.className = 'tool-card';
  intro.innerHTML = `
    <h3>账号登录</h3>
    <p>登录后可以使用账号 Cookie 获取更高画质，并让取流带上登录态。Cookie 只保存在本机 WebView 存储中，不会上传。</p>
    <div class="pill-note">${icon('info', 16)}<div>哔哩哔哩支持扫码登录和 Cookie 登录；抖音、快手、斗鱼使用独立登录窗口，
      在窗口里登录完点「读取登录状态」即可，不用手动复制 Cookie。</div></div>`;
  content.appendChild(intro);

  const rows = [
    { platform: 'bilibili', login: loadLogin('bilibili'), canLogin: true },
    { platform: 'douyu', login: loadLogin('douyu'), canLogin: true },
    { platform: 'douyin', login: loadLogin('douyin'), canLogin: true },
    { platform: 'kuaishou', login: loadLogin('kuaishou'), canLogin: true },
    { platform: 'huya', login: null, canLogin: false },
  ];

  for (const entry of rows) {
    const { platform, login } = entry;
    const row = document.createElement('div');
    row.className = 'settings-action-card';
    const logged = Boolean(login?.cookie);
    const isBili = platform === 'bilibili';
    const subtitle = logged
      ? isBili
        ? `${login.name || 'B 站用户'}${login.uid ? ` · UID ${login.uid}` : ''}`
        : `${login.name || '已登录'} · Cookie ${String(login.cookie).length} 字符`
      : entry.canLogin
        ? isBili
          ? '未登录 · 支持扫码 / Cookie'
          : platform === 'douyu'
            ? '未登录 · 支持 Cookie'
            : '未登录 · 支持网页登录'
        : '暂不支持账号登录';
    row.innerHTML = `
      <div class="action-icon" style="background:transparent">${
        logged && isBili && login.avatar
          ? avatarHtml(login.name, login.avatar, 30)
          : `<img class="platform-img" src="assets/${platformAsset(platform)}.png" width="28" height="28" alt="" />`
      }</div>
      <div class="action-text"><h4>${escapeHtml(PLATFORM_META[platform].name)}</h4><p>${escapeHtml(subtitle)}</p></div>
      <button class="btn small ${logged ? 'ghost' : 'primary'}" ${entry.canLogin ? '' : 'disabled'}>${logged ? '退出登录' : '登录'}</button>`;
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
        toast(`已退出${PLATFORM_META[platform].name}`, 'success');
        repaint();
      });
    } else if (entry.canLogin) {
      button.addEventListener('click', () => {
        if (isBili) openBiliLogin(repaint);
        else if (platform === 'douyu') openDouyuLogin(repaint);
        else openWebLogin(platform, repaint);
      });
    }
    content.appendChild(row);
  }
}

function openBiliLogin(onDone) {
  let timer = 0;
  let stopped = false;
  let qrKey = '';
  const body = document.createElement('div');
  body.className = 'login-body';
  body.innerHTML = `
    <div class="login-tabs">
      <button class="login-tab active" data-tab="qr">扫码登录</button>
      <button class="login-tab" data-tab="cookie">Cookie 登录</button>
    </div>
    <div class="login-panel" data-panel="qr">
      <div class="login-qr-box" id="bili-qr-box"><span class="spinner"></span></div>
      <div class="login-status" id="bili-qr-status">正在生成二维码…</div>
      <button class="btn small ghost" id="bili-qr-refresh">${icon('refresh', 14)} 刷新二维码</button>
    </div>
    <div class="login-panel hidden" data-panel="cookie">
      <p class="login-hint">在浏览器登录 bilibili.com，从开发者工具 Application → Cookies 复制完整 Cookie，至少包含 SESSDATA、bili_jct、DedeUserID。</p>
      <textarea class="input login-cookie" id="bili-cookie-input" placeholder="SESSDATA=...; bili_jct=...; DedeUserID=..."></textarea>
      <div class="login-actions"><button class="btn primary" id="bili-cookie-save">验证并登录</button></div>
    </div>`;

  const modal = openModal({
    title: '哔哩哔哩登录',
    subtitle: '扫码或在浏览器登录后粘贴 Cookie',
    width: 520,
    body,
    actions: [{ label: '关闭', kind: 'ghost' }],
    onClose: () => {
      stopped = true;
      clearInterval(timer);
    },
  });

  const qrBox = body.querySelector('#bili-qr-box');
  const qrStatus = body.querySelector('#bili-qr-status');
  const refresh = body.querySelector('#bili-qr-refresh');

  function finish(cookie, user) {
    clearInterval(timer);
    stopped = true;
    saveLogin('bilibili', {
      cookie,
      name: user?.name || 'B 站用户',
      avatar: user?.avatar || '',
      uid: user?.uid || '',
    });
    api
      .setCookie('bilibili', cookie)
      .then(() => {
        toast(`已登录：${user?.name || 'B 站用户'}`, 'success');
        modal.close();
        onDone();
      })
      .catch((error) => {
        qrStatus.textContent = `保存登录态失败：${error}`;
        stopped = false;
      });
  }

  async function poll() {
    if (stopped || !qrKey) return;
    try {
      const result = await api.biliQrPoll(qrKey);
      if (stopped) return;
      qrStatus.textContent = result.message;
      if (result.status === 'authorized' && result.cookie) {
        finish(result.cookie, result.user);
      } else if (result.status === 'expired' || result.status === 'error') {
        clearInterval(timer);
        refresh.classList.add('primary');
      }
    } catch (error) {
      qrStatus.textContent = `轮询失败：${error}`;
    }
  }

  async function loadQr() {
    clearInterval(timer);
    qrStatus.textContent = '正在生成二维码…';
    qrBox.innerHTML = '<span class="spinner"></span>';
    refresh.classList.remove('primary');
    try {
      const payload = await api.biliQrGenerate();
      if (stopped) return;
      qrKey = payload.key;
      if (!window.qrcode) throw new Error('二维码组件未加载');
      const qr = window.qrcode(0, 'M');
      qr.addData(payload.url);
      qr.make();
      qrBox.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8 });
      qrStatus.textContent = '请使用哔哩哔哩手机客户端扫码';
      timer = setInterval(poll, 2200);
    } catch (error) {
      qrBox.innerHTML = `<span class="login-error">${escapeHtml(error)}</span>`;
      qrStatus.textContent = '二维码生成失败，请重试';
    }
  }

  refresh.addEventListener('click', loadQr);
  body.querySelectorAll('.login-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      body.querySelectorAll('.login-tab').forEach((item) => item.classList.toggle('active', item === tab));
      body.querySelectorAll('.login-panel').forEach((panel) => {
        panel.classList.toggle('hidden', panel.dataset.panel !== tab.dataset.tab);
      });
    });
  });
  body.querySelector('#bili-cookie-save').addEventListener('click', async () => {
    const cookie = body.querySelector('#bili-cookie-input').value.trim();
    if (!cookie) {
      toast('请先粘贴 Cookie', 'error');
      return;
    }
    try {
      const user = await api.loginStatus('bilibili', cookie);
      if (!user.logged_in) {
        toast(user.message || 'Cookie 无效', 'error');
        return;
      }
      finish(cookie, user);
    } catch (error) {
      toast(`验证失败：${error}`, 'error');
    }
  });
  loadQr();
}

function openDouyuLogin(onDone) {
  const body = document.createElement('div');
  body.className = 'login-body';
  body.innerHTML = `
    <p class="login-hint">先用浏览器打开斗鱼并登录，然后从开发者工具 Application → Cookies 复制 <strong>www.douyu.com</strong> 的完整 Cookie（含 acf_auth、acf_uid、acf_did 等），粘贴到这里。登录态只保存在本机，并会用于取流。</p>
    <textarea class="input login-cookie" id="douyu-cookie-input" placeholder="acf_auth=...; acf_uid=...; acf_did=..."></textarea>
    <div class="login-actions">
      <button class="btn small ghost" id="douyu-open-web">打开斗鱼网页</button>
      <button class="btn primary" id="douyu-cookie-save">保存并登录</button>
    </div>`;
  const modal = openModal({
    title: '斗鱼登录',
    subtitle: '当前版本使用 Cookie 登录',
    width: 540,
    body,
    actions: [{ label: '关闭', kind: 'ghost' }],
  });
  body.querySelector('#douyu-open-web').addEventListener('click', () => api.openUrl('https://www.douyu.com/'));
  body.querySelector('#douyu-cookie-save').addEventListener('click', async () => {
    const cookie = body.querySelector('#douyu-cookie-input').value.trim();
    if (!cookie) {
      toast('请先粘贴 Cookie', 'error');
      return;
    }
    try {
      const user = await api.loginStatus('douyu', cookie);
      if (!user.logged_in) {
        toast(user.message || 'Cookie 无效', 'error');
        return;
      }
      await api.setCookie('douyu', cookie);
      saveLogin('douyu', { cookie, name: '斗鱼账号' });
      toast('斗鱼登录态已保存', 'success');
      modal.close();
      onDone();
    } catch (error) {
      toast(`保存失败：${error}`, 'error');
    }
  });
}

/**
 * 抖音 / 快手（以及任何有网页登录页的平台）的登录框。
 *
 * 登录本身在一个独立窗口里完成，和主窗口共用 WebView2 的 Cookie 存储；
 * 这里只负责「打开窗口」和「把 Cookie 读回来」，不让用户去开发者工具里翻。
 */
function openWebLogin(platform, onDone) {
  const meta = PLATFORM_META[platform];
  const body = document.createElement('div');
  body.className = 'login-body';
  body.innerHTML = `
    <p class="login-hint">点「打开登录窗口」会弹出一个独立窗口，在窗口里扫码或输入账号登录 ${escapeHtml(meta.name)}。
      登录完成后回到这里点「读取登录状态」，客户端会直接从窗口里取出 Cookie，不需要手动复制。</p>
    <div class="login-actions">
      <button class="btn primary" id="web-login-open">打开登录窗口</button>
      <button class="btn" id="web-login-capture">读取登录状态</button>
    </div>
    <div class="login-status" id="web-login-status">还没有读取登录状态</div>`;
  const modal = openModal({
    title: `${meta.name}登录`,
    subtitle: '独立登录窗口 · 登录后自动读取 Cookie',
    width: 540,
    body,
    actions: [{ label: '关闭', kind: 'ghost' }],
  });

  const status = body.querySelector('#web-login-status');
  const openButton = body.querySelector('#web-login-open');
  const captureButton = body.querySelector('#web-login-capture');

  openButton.addEventListener('click', async () => {
    openButton.disabled = true;
    status.textContent = '正在打开登录窗口…';
    try {
      await api.openLoginWindow(platform);
      status.textContent = '登录窗口已打开：在窗口里完成扫码或账号登录，然后回到这里点「读取登录状态」';
    } catch (error) {
      status.textContent = `打开失败：${error}`;
    } finally {
      openButton.disabled = false;
    }
  });

  captureButton.addEventListener('click', async () => {
    captureButton.disabled = true;
    captureButton.textContent = '读取中…';
    status.textContent = '正在读取窗口里的 Cookie…';
    try {
      const { user, cookie } = await api.captureLogin(platform);
      if (!user.logged_in) {
        status.textContent = user.message || '没有读到登录状态';
        return;
      }
      await api.setCookie(platform, cookie);
      saveLogin(platform, {
        cookie,
        name: user.name || `${meta.name}账号`,
        avatar: user.avatar || '',
        uid: user.uid || '',
      });
      status.textContent = user.message || '已登录';
      toast(`已登录：${user.name || meta.name}`, 'success');
      modal.close();
      onDone();
    } catch (error) {
      status.textContent = `读取失败：${error}`;
    } finally {
      captureButton.disabled = false;
      captureButton.textContent = '读取登录状态';
    }
  });
}
