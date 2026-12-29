// 平台登录弹窗：按「扫码 > 内嵌登录窗口 > Cookie」顺序提供平台可用的方式。
import {
  api,
  PLATFORM_META,
  buttonHtml,
  escapeHtml,
  openModal,
  saveLogin,
  showToast,
} from './shared.js';
import { createSegGroup } from '../../ui/controls/index.js';

export const LOGIN_METHODS = {
  bilibili: ['qr', 'web', 'cookie'],
  douyu: ['qr', 'web', 'cookie'],
  douyin: ['web', 'cookie'],
  kuaishou: ['qr', 'web', 'cookie'],
  huya: ['qr', 'web', 'cookie'],
};

const METHOD_SHORT = { qr: '扫码', web: '内嵌', cookie: 'Cookie' };
const METHOD_TABS = { qr: '扫码登录', web: '内嵌登录', cookie: 'Cookie 登录' };

const WEB_HINTS = {
  bilibili:
    '在独立窗口中打开哔哩哔哩登录页，完成扫码或账号登录后会自动读取登录状态并保存。',
  douyu: '在独立窗口中打开斗鱼登录页，完成扫码或账号登录后会自动读取登录状态并保存。',
  douyin:
    '在独立窗口中打开抖音首页，点页面右上角「登录」完成扫码或验证码登录；登录成功后会读取完整 Cookie 并自动保存。',
  kuaishou: '在独立窗口中打开快手直播页，点页面右上角「登录」完成扫码或验证码登录，登录成功后会自动读取 Cookie 与 kwfv1 并保存。',
  huya: '在独立窗口中打开虎牙网页，点页面右上角「登录」完成扫码或账号登录，登录成功后会自动保存。',
};

const QR_HINTS = {
  bilibili: '请使用哔哩哔哩手机客户端扫码',
  douyu: '请使用斗鱼手机客户端扫码',
  kuaishou: '请使用快手手机客户端扫码',
  huya: '请使用虎牙手机客户端扫码',
};

const COOKIE_HINTS = {
  bilibili:
    '在浏览器登录 bilibili.com，从开发者工具 Application → Cookies 复制完整 Cookie，至少包含 <strong>SESSDATA</strong>、<strong>bili_jct</strong>、<strong>DedeUserID</strong>。',
  douyu:
    '在浏览器登录 www.douyu.com，复制完整 Cookie，至少包含 <strong>acf_auth</strong>、<strong>acf_uid</strong>、<strong>acf_did</strong>。',
  douyin:
    '在浏览器登录 www.douyin.com，复制完整 Cookie（含 www.douyin.com 的 ttwid、msToken 等），至少包含 <strong>sessionid</strong> 或 <strong>sessionid_ss</strong>；只填 ttwid 无法搜索。',
  kuaishou:
    '在浏览器登录 live.kuaishou.com，复制完整 Cookie，至少包含 <strong>userId</strong>、<strong>kuaishou.live.web_st</strong> 与 <strong>kwfv1</strong>（可在 localStorage 里复制）。',
  huya: '在浏览器登录 www.huya.com，复制完整 Cookie，至少包含 <strong>udb_biztoken</strong> 与 <strong>yyuid</strong>。',
};

const COOKIE_PLACEHOLDERS = {
  bilibili: 'SESSDATA=...; bili_jct=...; DedeUserID=...',
  douyu: 'acf_auth=...; acf_uid=...; acf_did=...',
  douyin: 'sessionid=...; sessionid_ss=...',
  kuaishou: 'userId=...; kuaishou.live.web_st=...',
  huya: 'udb_biztoken=...; yyuid=...',
};

const WEB_URLS = {
  bilibili: 'https://www.bilibili.com/',
  douyu: 'https://www.douyu.com/',
  douyin: 'https://www.douyin.com/',
  kuaishou: 'https://live.kuaishou.com/',
  huya: 'https://www.huya.com/',
};

export function loginMethods(platform) {
  return LOGIN_METHODS[platform] || [];
}

export function loginMethodSummary(platform) {
  return loginMethods(platform)
    .map((method) => METHOD_SHORT[method])
    .join(' / ');
}

export function openAccountLogin(platform, onDone) {
  const methods = loginMethods(platform);
  if (!methods.length) return;
  const meta = PLATFORM_META[platform];
  const fallbackName = `${meta.name.replace(/直播$/, '')}账号`;

  const body = document.createElement('div');
  body.className = 'login-body';
  body.innerHTML = `
    <div class="login-tabs"></div>
    ${
      methods.includes('qr')
        ? `<div class="login-panel" data-panel="qr">
      <div class="login-qr-box" data-qr-box><span class="spinner"></span></div>
      <div class="login-status" data-qr-status>正在生成二维码…</div>
      ${buttonHtml({ label: '刷新二维码', variant: 'ghost', small: true, icon: 'refresh', iconSize: 14, id: 'login-qr-refresh' })}
    </div>`
        : ''
    }
    ${
      methods.includes('web')
        ? `<div class="login-panel" data-panel="web">
      <p class="login-hint">${escapeHtml(WEB_HINTS[platform])}</p>
      <div class="login-actions">
        ${buttonHtml({ label: '打开登录窗口', variant: 'primary', id: 'login-web-open' })}
        ${buttonHtml({ label: '读取登录状态', id: 'login-web-capture' })}
      </div>
      <div class="login-status" data-web-status>还没有打开登录窗口</div>
    </div>`
        : ''
    }
    <div class="login-panel" data-panel="cookie">
      <p class="login-hint">${COOKIE_HINTS[platform]}</p>
      <textarea class="input login-cookie" data-cookie-input placeholder="${escapeHtml(COOKIE_PLACEHOLDERS[platform])}"></textarea>
      <div class="login-actions">
        ${buttonHtml({ label: '用浏览器打开', variant: 'ghost', small: true, id: 'login-cookie-open' })}
        ${buttonHtml({ label: '验证并登录', variant: 'primary', id: 'login-cookie-save' })}
      </div>
      <div class="login-status" data-cookie-status></div>
    </div>`;

  const state = { active: methods[0], stopped: false, finishing: false };
  let qrTimer = 0;
  let qrKey = '';
  let qrDone = false;
  let webTimer = 0;
  let webBusy = false;

  const modal = openModal({
    title: `${meta.name}登录`,
    subtitle: methods.map((method) => METHOD_TABS[method]).join(' · '),
    width: 540,
    body,
    actions: [{ label: '关闭', kind: 'ghost nav' }],
    onClose: () => {
      state.stopped = true;
      stopQr();
      stopWeb();
    },
  });

  async function finish(cookie, user) {
    if (state.finishing || state.stopped) return;
    state.finishing = true;
    stopQr();
    stopWeb();
    try {
      await api.setCookie(platform, cookie);
    } catch (error) {
      state.finishing = false;
      showToast(`保存登录态失败：${error}`, 'error');
      return;
    }
    saveLogin(platform, {
      cookie,
      name: user?.name || fallbackName,
      avatar: user?.avatar || '',
      uid: user?.uid || '',
    });
    showToast(`已登录：${user?.name || fallbackName}`, 'success');
    if (!state.stopped) modal.close();
    onDone();
  }

  // ---------------------------------------------------------------- 扫码
  const qrBox = body.querySelector('[data-qr-box]');
  const qrStatus = body.querySelector('[data-qr-status]');
  const qrRefresh = body.querySelector('#login-qr-refresh');

  function stopQr() {
    if (qrTimer) {
      clearInterval(qrTimer);
      qrTimer = 0;
    }
  }

  function scheduleQrPoll(delay = 1500) {
    stopQr();
    if (state.stopped || state.finishing || qrDone || !qrKey || state.active !== 'qr') return;
    qrTimer = setTimeout(pollQr, delay);
  }

  function startQrPolling() {
    scheduleQrPoll(1500);
  }

  async function pollQr() {
    qrTimer = 0;
    if (state.stopped || qrDone || !qrKey || state.active !== 'qr') return;
    try {
      const result = await api.loginQrPoll(platform, qrKey);
      if (state.stopped || qrDone || state.active !== 'qr') return;
      if (result.key) qrKey = result.key;
      qrStatus.textContent = result.message;
      if (result.status === 'authorized' && result.cookie) {
        qrDone = true;
        stopQr();
        await finish(result.cookie, result.user);
      } else if (result.status === 'expired' || result.status === 'error') {
        qrDone = true;
        stopQr();
        qrRefresh?.classList.add('primary');
      } else {
        // 上一次请求返回后再发下一次：快手扫码是长轮询，不能用固定间隔叠请求。
        scheduleQrPoll(1500);
      }
    } catch (error) {
      if (state.stopped || qrDone || state.active !== 'qr') return;
      qrStatus.textContent = `轮询失败：${error}`;
      scheduleQrPoll(2500);
    }
  }

  async function loadQr() {
    stopQr();
    qrDone = false;
    qrKey = '';
    qrStatus.textContent = '正在生成二维码…';
    qrBox.innerHTML = '<span class="spinner"></span>';
    qrRefresh?.classList.remove('primary');
    try {
      const payload = await api.loginQrGenerate(platform);
      if (state.stopped) return;
      qrKey = payload.key;
      if (payload.image) {
        const image = document.createElement('img');
        image.src = payload.image;
        image.alt = '登录二维码';
        qrBox.replaceChildren(image);
      } else {
        if (!window.qrcode) throw new Error('二维码组件未加载');
        const qr = window.qrcode(0, 'M');
        qr.addData(payload.url);
        qr.make();
        qrBox.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8 });
      }
      qrStatus.textContent = QR_HINTS[platform] || '请使用手机客户端扫码';
      startQrPolling();
    } catch (error) {
      qrBox.innerHTML = `<span class="login-error">${escapeHtml(error)}</span>`;
      qrStatus.textContent = '二维码生成失败，请重试';
    }
  }

  // ---------------------------------------------------------------- 内嵌登录窗口
  const webStatus = body.querySelector('[data-web-status]');
  const webOpen = body.querySelector('#login-web-open');
  const webCapture = body.querySelector('#login-web-capture');

  function stopWeb() {
    if (webTimer) {
      clearInterval(webTimer);
      webTimer = 0;
    }
  }

  function startWebPolling() {
    stopWeb();
    if (state.stopped) return;
    webTimer = setInterval(() => {
      if (!state.stopped && !state.finishing) captureWeb(true, false);
    }, 1500);
  }

  async function captureWeb(windowOnly, manual) {
    if (webBusy || state.stopped || state.finishing) return;
    webBusy = true;
    if (manual) webCapture.textContent = '读取中…';
    try {
      const result = await api.captureLogin(platform, windowOnly);
      if (state.stopped || state.finishing) return;
      if (result.user?.logged_in && result.cookie) {
        stopWeb();
        webStatus.textContent = result.user.message || '已读取登录状态';
        await finish(result.cookie, result.user);
        return;
      }
      if (windowOnly) {
        if (!result.window_open) {
          stopWeb();
          webStatus.textContent = '登录窗口已关闭，可重新打开窗口或改用 Cookie 登录';
        } else if (result.user?.message) {
          webStatus.textContent = result.user.message;
        }
      } else {
        webStatus.textContent = result.user?.message || '没有读到登录状态';
      }
    } catch (error) {
      if (manual) webStatus.textContent = `读取失败：${error}`;
    } finally {
      webBusy = false;
      if (manual) webCapture.textContent = '读取登录状态';
    }
  }

  webOpen?.addEventListener('click', async () => {
    webOpen.disabled = true;
    webStatus.textContent = '正在打开登录窗口…';
    try {
      await api.openLoginWindow(platform);
      if (state.stopped) return;
      webStatus.textContent = '登录窗口已打开：在窗口中完成登录，完成后会自动读取登录状态';
      startWebPolling();
    } catch (error) {
      webStatus.textContent = `打开失败：${error}`;
    } finally {
      webOpen.disabled = false;
    }
  });
  webCapture?.addEventListener('click', () => captureWeb(false, true));

  // ---------------------------------------------------------------- Cookie
  const cookieInput = body.querySelector('[data-cookie-input]');
  const cookieStatus = body.querySelector('[data-cookie-status]');
  const cookieSave = body.querySelector('#login-cookie-save');
  const cookieOpen = body.querySelector('#login-cookie-open');

  cookieOpen?.addEventListener('click', () => {
    api.openUrl(WEB_URLS[platform]).catch((error) => showToast(`打开网页失败：${error}`, 'error'));
  });
  cookieSave?.addEventListener('click', async () => {
    const cookie = cookieInput.value.trim();
    if (!cookie) {
      cookieStatus.textContent = '请先粘贴 Cookie';
      return;
    }
    cookieSave.disabled = true;
    cookieSave.textContent = '验证中…';
    cookieStatus.textContent = '正在验证 Cookie…';
    try {
      const user = await api.loginStatus(platform, cookie);
      if (state.stopped || state.finishing) return;
      if (!user.logged_in) {
        cookieStatus.textContent = user.message || 'Cookie 无效';
        return;
      }
      cookieStatus.textContent = '';
      await finish(cookie, user);
    } catch (error) {
      cookieStatus.textContent = `验证失败：${error}`;
    } finally {
      cookieSave.disabled = false;
      cookieSave.textContent = '验证并登录';
    }
  });

  // ---------------------------------------------------------------- 方式切换
  body.querySelectorAll('.login-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.panel !== state.active);
  });
  body.querySelector('.login-tabs').appendChild(
    createSegGroup({
      small: true,
      label: '登录方式',
      active: state.active,
      items: methods.map((method) => ({ value: method, label: METHOD_TABS[method] })),
      onPick: (tab) => {
        state.active = tab;
        body.querySelectorAll('.login-panel').forEach((panel) => {
          panel.classList.toggle('hidden', panel.dataset.panel !== tab);
        });
        if (tab === 'qr') startQrPolling();
        else stopQr();
      },
    })
  );

  if (methods.includes('qr')) {
    qrRefresh?.addEventListener('click', loadQr);
    loadQr();
  }
}
