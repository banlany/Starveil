// 应用入口：装配外壳与路由，启动时的一次性任务都在这里。
import { ALL_PLATFORMS, api, listFonts } from './data/api/index.js';
import { ACCOUNT_PLATFORMS, applyTheme, categorySlot, initHistory, loadFollow, loadLogin, loadSkinIcons, saveSettings, state } from './data/store/index.js';
import { mountNoticeBar, showToast } from './ui/components/index.js';
import { refreshReportNotices } from './report/notices.js';
import { webdavUrl } from './pages/settings/shared.js';
import { applyImport, decodeBundle } from './sync/bundle/index.js';
import { refreshFollowStatus } from './cards/follow-refresh.js';
import { installLogForwarding } from './core/log.js';
import { initTitlebar } from './ui/titlebar.js';
import { initTooltips } from './ui/tooltip.js';
import { applyPlatformFlags, IS_MOBILE } from './core/platform.js';
import { initLayout, portraitQuery } from './core/layout.js';
import { back, canGoBack, dropPagesWhere, go, render, start } from './app/router.js';
import { bindNavigation, initChrome } from './app/chrome/index.js';
import { applyScreenOrientation, setupWindowState } from './app/window.js';
import { initShortcuts } from './app/shortcuts.js';
import { initPullRefresh } from './app/pull-refresh.js';
import { showDisclaimer } from './app/disclaimer.js';
import { currentFollowRefresh } from './app/handlers.js';
import { checkUpdateNotice } from './app/update-notice.js';

const view = document.getElementById('view');

/// 启动时拉取 WebDAV 包：仅当云端比本机上次同步更新时应用，失败只写控制台。
async function autoPullSync() {
  const config = state.settings.sync?.webdav;
  if (!config?.autoPull || !config.url) return;
  const url = webdavUrl(config);
  try {
    const payload = await api.webdavDownload(url, config.username, config.password, config.insecureTls);
    const bundle = decodeBundle(JSON.parse(payload.content));
    const remoteAt = Date.parse(bundle.exportedAt || '') || 0;
    if (!remoteAt || remoteAt <= (Number(state.settings.sync.lastSyncAt) || 0)) return;
    // applyImport 会把包内的登录 Cookie 一并注回后端。
    await applyImport(bundle);
    state.settings.sync.lastSyncAt = Date.now();
    saveSettings();
    showToast('已从云端同步数据', 'success');
    render({ keepScroll: true, fresh: true });
  } catch (error) {
    console.warn('自动拉取云端同步失败', error);
  }
}

/// 横竖屏切换时重排设置页：竖屏是列表与分区页，横屏是两栏。
/// 两种布局的节点结构不同，设置页缓存随布局变化整批作废。
function initOrientationLayout() {
  portraitQuery.addEventListener('change', () => {
    dropPagesWhere((entry) => entry.route === 'settings');
    if (state.page === 'settings') render({ keepScroll: false, fresh: true });
  });
}

async function init() {
  // 先装异常转发：后面初始化出的错也要能落到日志文件里。
  installLogForwarding();
  // 平台标记须在任何渲染之前写入。
  applyPlatformFlags();
  initLayout();
  // 禁用 WebView 默认右键菜单，避免露出浏览器菜单/刷新等开发项。
  document.addEventListener('contextmenu', (event) => event.preventDefault());
  applyTheme();
  initTitlebar();
  // 接管页面里的 title：原生提示框是系统样式，跟皮肤无关。
  initTooltips();
  // 尽早应用上次选择的屏幕方向，减少启动时先按系统方向渲染再转过来的观感。
  applyScreenOrientation();
  // GPU 选择以模式文件为准，本机设置可能落后于实际启动参数。
  if (!IS_MOBILE) {
    api.gpuMode()
      .then((mode) => {
        if (!mode || state.settings.player.gpu === mode) return;
        state.settings.player.gpu = mode;
        saveSettings();
      })
      .catch(() => {});
  }
  // 写一行运行日志，便于确认页面真的执行了（出问题时看 starveil.log）。
  api.frontendLog('info', 'web', `页面已初始化，rail=${document.querySelectorAll('.rail-btn').length}`);
  state.platform = ALL_PLATFORMS.includes(state.settings.home?.platform) ? state.settings.home.platform : 'bilibili';
  // 外壳与路由互相调用，动作在这里接上。
  bindNavigation({ render, go });
  initChrome();
  mountNoticeBar(document.getElementById('notice-root'));
  initShortcuts({ go, back, canGoBack });
  initPullRefresh(view);
  initOrientationLayout();
  // 观看记录存本机数据库，载入完成后再进入页面。
  await initHistory();
  start();
  // 报告上线提示：年度 12 月 15 日起，月报每月 1 日起；已有阅读记录的不再弹出。
  void refreshReportNotices((period) => go('report', { period }));
  setupWindowState();
  showDisclaimer();
  // 恢复各平台登录 Cookie。
  for (const platform of ACCOUNT_PLATFORMS) {
    const login = loadLogin(platform);
    if (login?.cookie) {
      api.setCookie(platform, login.cookie).catch((error) => console.warn('恢复登录态失败', platform, error));
    }
  }
  // 启动时自动拉取云端同步包（默认关闭，需在设置里显式打开）。
  setTimeout(autoPullSync, 1500);
  // 静默检查新版本：24 小时内最多一次，有更新时以统一提示条告知。
  setTimeout(() => void checkUpdateNotice(), 5000);
  // 启动刷新关注状态（默认关闭）：等登录 Cookie 恢复完再发请求。
  // 关注页已挂载时走页面入口，按钮转起来、完成后就地更新；否则静默拉取。
  setTimeout(() => {
    if (!state.settings.follow?.refreshOnLaunch || !loadFollow().length) return;
    const run = currentFollowRefresh() || refreshFollowStatus;
    Promise.resolve(run({ silent: true })).catch((error) => console.warn('启动刷新关注失败', error));
  }, 2500);
  // 预加载分类树，切换分类页更快。
  setTimeout(() => {
    const slot = categorySlot();
    if (slot.tree.length || slot.loading) return;
    slot.loading = true;
    api.categories(slot.platform)
      .then((tree) => {
        if (!slot.tree.length) slot.tree = tree;
      })
      .catch(() => {})
      .finally(() => {
        slot.loading = false;
      });
  }, 1200);
  // 系统字体清单首次枚举要一两秒，空闲时先读一次，打开字体选择时直接可用。
  setTimeout(() => listFonts(), 3000);
}

/// 多路画面的独立播放窗口：窗口 label 以 player- 开头，只跑独立播放器，不装配主界面。
function isPlayerWindow() {
  const label = window.__TAURI__?.window?.getCurrentWindow?.()?.label || '';
  return String(label).startsWith('player-');
}

if (isPlayerWindow()) {
  import('./player-window.js')
    .then((module) => module.startPlayerWindow())
    .catch((error) => {
      console.error(error);
      document.body.textContent = `播放窗口启动失败：${error}`;
    });
} else {
  /// 启动顺序：先加载皮肤图标表，再 init。
  loadSkinIcons()
    .catch(() => {})
    .then(init);
}
