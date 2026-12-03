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
import { openLogPanel } from './log.js';
import { applyCustomTitlebar } from '../../titlebar.js';

export function paintAbout(content, ctx) {
  const card = document.createElement('div');
  card.className = 'settings-group about-card';
  card.innerHTML = `
    <div class="about-logo"><img src="assets/logo.png" alt="" /></div>
    <h2>Starveil</h2>
    <p class="about-vision">把喜欢的直播，放在同一幕</p>
    <p>聚合直播客户端 · Tauri 2 + ${IS_MOBILE ? 'WebView' : 'WebView2'}</p>
    <span class="about-version" id="about-version">${FALLBACK_VERSION}</span>
    <div class="settings-group" style="margin-top:22px;text-align:left">
      <div class="setting-row"><div class="setting-info"><div class="setting-title">协议层</div><div class="setting-desc">哔哩哔哩 / 斗鱼 / 虎牙（Rust live_core）</div></div></div>
      <div class="setting-row"><div class="setting-info"><div class="setting-title">播放</div><div class="setting-desc">mpegts.js · FLV over MSE</div></div></div>
      <div class="setting-row"><div class="setting-info"><div class="setting-title">界面</div><div class="setting-desc">HTML / CSS / ES Modules，无前端框架</div></div></div>
      <div class="setting-row"><div class="setting-info"><div class="setting-title">致敬</div><div class="setting-desc">界面与交互参考 dart_simple_live（xiaoyaocz）</div></div></div>
    </div>`;
  content.appendChild(card);
  // 连点版本号 7 次解锁「发送弹幕」（见 docs/hidden-features.md）。
  const versionLabel = card.querySelector('#about-version');
  let taps = 0;
  let lastTap = 0;
  versionLabel.addEventListener('click', async () => {
    const now = Date.now();
    taps = now - lastTap < 1500 ? taps + 1 : 1;
    lastTap = now;
    if (taps < 7) {
      // 点到第 4 下才开始给提示，正常浏览版本号的人不会误触发。
      if (taps >= 4) toast(`再点 ${7 - taps} 次…`, 'success');
      return;
    }
    taps = 0;
    const unlocked = Boolean(getSetting('danmaku.sendUnlocked'));
    const ok = await confirmDialog({
      title: unlocked ? '关闭实验功能' : '开启实验功能',
      text: unlocked
        ? '关闭后「弹幕设置 → 允许发送弹幕」会重新隐藏，已经发出去的弹幕不受影响。'
        : '发送弹幕会以你的账号向直播间发出真实消息，内容会公开显示。发送过快或内容违规可能被平台限流、禁言甚至封禁，风险由你自己承担。解锁后还需要到「弹幕设置」里手动打开开关；目前只有哔哩哔哩实现了发送接口，并且要求先登录。',
      okLabel: unlocked ? '关闭' : '我了解风险，解锁',
      danger: !unlocked,
    });
    if (!ok) return;
    setSetting('danmaku.sendUnlocked', !unlocked);
    // 关掉实验功能时顺手把发送开关也关掉，否则聊天栏的输入框还会留着。
    if (unlocked) setSetting('danmaku.sendEnabled', false);
    toast(
      unlocked ? '已关闭实验功能' : '已解锁：到「弹幕设置」里打开「允许发送弹幕」',
      'success',
    );
  });
  // 版本号以打包配置为准：能读到运行时就覆盖，读不到（浏览器演示）显示兜底值。
  (async () => {
    const label = card.querySelector('#about-version');
    if (!label) return;
    try {
      const version = await window.__TAURI__?.app?.getVersion?.();
      if (version) label.textContent = version;
    } catch {
      /* 保持兜底版本 */
    }
  })();
  const actions = document.createElement('div');
  actions.className = 'settings-action-card';
  actions.innerHTML = `
    <div class="action-icon">${icon('github', 20)}</div>
    <div class="action-text"><h4>项目主页</h4><p>本项目的源码、更新日志与问题反馈</p></div>
    <button class="btn small">打开</button>`;
  actions.querySelector('button').addEventListener('click', () => api.openUrl(PROJECT_REPO));
  content.appendChild(actions);

  const reference = document.createElement('div');
  reference.className = 'settings-action-card';
  reference.innerHTML = `
    <div class="action-icon">${icon('github', 20)}</div>
    <div class="action-text"><h4>参考项目</h4><p>dart_simple_live —— 界面与协议层的来源</p></div>
    <button class="btn small">打开</button>`;
  reference.querySelector('button').addEventListener('click', () => api.openUrl(REFERENCE_REPO));
  content.appendChild(reference);

  const licenses = document.createElement('div');
  licenses.className = 'settings-action-card';
  licenses.innerHTML = `
    <div class="action-icon">${icon('shield', 20)}</div>
    <div class="action-text"><h4>许可与致谢</h4><p>协议层来源、第三方开源库与素材署名</p></div>
    <button class="btn small">查看</button>`;
  licenses.querySelector('button').addEventListener('click', () => openSection('licenses', ctx));
  content.appendChild(licenses);

  // 免责声明、运行日志、重置设置都属于「应用」层面的杂项，收在这里。
  const disclaimer = document.createElement('div');
  disclaimer.className = 'settings-action-card';
  disclaimer.innerHTML = `
    <div class="action-icon">${icon('shield', 20)}</div>
    <div class="action-text"><h4>免责声明</h4><p>数据来源、使用范围与责任边界</p></div>
    <button class="btn small">查看</button>`;
  disclaimer.querySelector('button').addEventListener('click', () => openSection('disclaimer', ctx));
  content.appendChild(disclaimer);

  const logs = document.createElement('div');
  logs.className = 'settings-action-card';
  logs.innerHTML = `
    <div class="action-icon">${icon('info', 20)}</div>
    <div class="action-text"><h4>运行日志</h4><p>查看最近的记录；可关闭记录，出问题时复制或分享出来</p></div>
    <button class="btn small">查看</button>`;
  logs.querySelector('button').addEventListener('click', () => openLogPanel());
  content.appendChild(logs);

  const reset = document.createElement('div');
  reset.className = 'settings-action-card';
  reset.innerHTML = `
    <div class="action-icon">${icon('refresh', 20)}</div>
    <div class="action-text"><h4>重置所有设置</h4><p>恢复默认外观、播放、弹幕等选项；不会删除关注和观看记录</p></div>
    <button class="btn small danger">重置</button>`;
  reset.querySelector('button').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '重置设置', text: '所有设置将恢复默认值，确定继续吗？', okLabel: '重置', danger: true });
    if (!ok) return;
    resetSettings();
    applyCustomTitlebar();
    // GPU 模式存在数据目录里，重置设置时一并回到自动。
    if (!IS_MOBILE) api.setGpuMode('auto').catch(() => {});
    applyTheme();
    toast('已恢复默认设置', 'success');
    ctx.go('settings');
  });
  content.appendChild(reset);
}

/// 运行日志面板：查看最近 300 行、开关记录、切级别、复制 / 分享 / 打开目录、清空。
export function paintLicenses(content, ctx) {
  const intro = document.createElement('div');
  intro.className = 'tool-card';
  intro.innerHTML = `
    <h3>授权说明</h3>
    <p>Starveil 本身以 GPL-3.0 发布。下面列出的是本项目依赖或移植的上游项目，
       各自的授权不因本项目而改变。</p>
    <div class="pill-note">${icon('info', 16)}<div>直播平台的取流与弹幕均为各站私有接口，
      本项目没有从零逆向，协议实现移植自上表所列的开源项目。</div></div>`;
  content.appendChild(intro);

  const readme = document.createElement('div');
  readme.className = 'settings-action-card';
  readme.innerHTML = `
    <div class="action-icon">${icon('github', 20)}</div>
    <div class="action-text"><h4>完整声明</h4><p>仓库根目录的 THANKS.md（含素材与免责说明）</p></div>
    <button class="btn small">打开</button>`;
  readme.querySelector('button').addEventListener('click', () => api.openUrl(`${PROJECT_REPO}/blob/main/THANKS.md`));
  content.appendChild(readme);

  for (const [title, rows] of [
    ['协议层来源', LICENSE_UPSTREAM],
    ['开源库', LICENSE_LIBS],
  ]) {
    const label = document.createElement('div');
    label.className = 'settings-group-label';
    label.textContent = title;
    content.appendChild(label);
    const group = document.createElement('div');
    group.className = 'settings-group';
    for (const [name, license, purpose] of rows) {
      const row = document.createElement('div');
      row.className = 'setting-row';
      row.innerHTML = `
        <div class="setting-info">
          <div class="setting-title">${escapeHtml(name)}</div>
          <div class="setting-desc">${escapeHtml(purpose)}</div>
        </div>
        <span class="item-value">${escapeHtml(license)}</span>`;
      group.appendChild(row);
    }
    content.appendChild(group);
  }

  const assets = document.createElement('div');
  assets.className = 'tool-card';
  assets.innerHTML = `
    <h3>素材、商标与签名脚本</h3>
    <p>「哔哩哔哩」「斗鱼」「虎牙」「抖音」「快手」等名称与图标是各公司的商标，
       本项目仅用于指示所对接的平台，与各公司无隶属或合作关系。</p>
    <p>抖音游戏分类的封面素材来自 dart_simple_live 的 DouyinGameArtwork，
       原始来源含 App Store / Steam / FLATICON 等，<b>仅限非商业使用</b>，不并入 GPL-3.0 授权。</p>
    <p>抖音取流所需的 a_bogus 签名脚本沿用 dart 版内置内容，
       原作者声明为「仅供学习交流，禁止商业与违法用途」，著作权归原作者所有。</p>`;
  content.appendChild(assets);
}

export function paintDisclaimer(content, ctx, repaint) {
  const card = document.createElement('div');
  card.className = 'tool-card';
  card.innerHTML = `
    <h3>免责声明</h3>
    <p>本应用仅用于学习与技术研究，所有直播内容、弹幕与商标均归各平台及主播所有。应用不提供任何直播源，也不对内容的合法性、准确性作任何保证。</p>
    <p>请遵守所在地区的法律法规以及各直播平台的服务条款。因使用本应用产生的任何纠纷或损失，开发者不承担责任。</p>
    <p>如果你不希望自己的直播间被展示，请通过平台渠道联系下架；本应用不存储、不转播任何视频内容。</p>
    <div class="pill-note">${icon('shield', 16)}<div>继续使用即表示你已阅读并同意上述说明。</div></div>`;
  content.appendChild(card);
  const action = document.createElement('div');
  action.className = 'settings-action-card';
  action.innerHTML = `
    <div class="action-icon">${icon(state.settings.disclaimerAccepted ? 'check' : 'info', 20)}</div>
    <div class="action-text"><h4>${state.settings.disclaimerAccepted ? '已阅读并同意' : '尚未确认'}</h4><p>首次启动时会弹出确认窗口</p></div>
    <button class="btn small primary">${state.settings.disclaimerAccepted ? '重新阅读' : '已阅读并同意'}</button>`;
  action.querySelector('button').addEventListener('click', () => {
    state.settings.disclaimerAccepted = true;
    state.settings.firstRun = false;
    localStorage.setItem('simple-live.settings.v2', JSON.stringify(state.settings));
    toast('已记录同意状态', 'success');
    repaint();
  });
  content.appendChild(action);
}
