import {
  api,
  applyTheme,
  getSetting,
  resetSettings,
  setSetting,
  state,
  icon,
  IS_MOBILE,
  confirmDialog,
  escapeHtml,
  showToast,
  FALLBACK_VERSION,
  PROJECT_REPO,
  REFERENCE_REPO,
  LICENSE_UPSTREAM,
  LICENSE_LIBS,
  openSection,
  createActionRow,
  appendSection,
  openModal,
} from './shared.js';
import { openLogPanel } from './log.js';
import { applyCustomTitlebar } from '../../ui/titlebar.js';

/// 检查更新弹窗：点击后立即打开并查询，结果（已是最新 / 新版本 / 失败）在同一弹窗内更新。
function openUpdateDialog() {
  const body = document.createElement('div');
  body.className = 'update-notes';
  body.innerHTML = '<p class="update-loading"><span class="spinner"></span>正在查询 GitHub 最新发布…</p>';
  const modal = openModal({
    title: '检查更新',
    width: 460,
    body,
    actions: [{ label: '关闭' }],
  });
  const alive = () => modal.panel.isConnected && !modal.panel.closest('.modal-overlay')?.classList.contains('closing');
  api.checkUpdate().then((info) => {
    if (!alive()) return;
    const current = escapeHtml(info.current || FALLBACK_VERSION);
    if (!info.has_update) {
      modal.setTitle('已是最新版本');
      body.innerHTML = `<p>当前版本 ${current} 已是 GitHub 最新发布。</p>`;
      modal.setActions([{ label: '知道了', kind: 'primary' }]);
      return;
    }
    const published = String(info.published_at || '').slice(0, 10);
    const notes = String(info.notes || '').trim();
    modal.setTitle(`发现新版本 ${info.latest || ''}`);
    body.innerHTML = `
      <p>当前版本 ${current}，最新版本 ${escapeHtml(info.latest || '')}${published ? ` · 发布于 ${escapeHtml(published)}` : ''}。</p>
      ${notes ? `<div class="update-notes-text">${escapeHtml(notes)}</div>` : ''}`;
    modal.setActions([
      { label: '稍后', kind: 'ghost' },
      { label: '打开下载页', kind: 'primary', onClick: () => api.openUrl(info.url) },
    ]);
  }).catch((error) => {
    if (!alive()) return;
    modal.setTitle('检查更新失败');
    body.innerHTML = `<p>${escapeHtml(String(error))}</p><p class="update-hint">请检查网络后重试，或前往 GitHub 发布页手动下载。</p>`;
    modal.setActions([{ label: '关闭' }]);
  });
}

export function paintAbout(content, ctx) {
  const card = document.createElement('div');
  card.className = 'settings-group about-card';
  card.innerHTML = `
    <div class="about-logo"><img src="assets/logo.png" alt="" /></div>
    <h2>Starveil</h2>
    <p class="about-vision">把喜欢的直播，放在同一幕</p>
    <p>聚合直播客户端 · Tauri 2 + ${IS_MOBILE ? 'WebView' : 'WebView2'}</p>
    <span class="about-version" id="about-version">${FALLBACK_VERSION}</span>`;
  appendSection(content, '应用信息', card);
  // 连点版本号 7 次解锁实验开关。
  const versionLabel = card.querySelector('#about-version');
  let taps = 0;
  let lastTap = 0;
  versionLabel.addEventListener('click', async () => {
    const now = Date.now();
    taps = now - lastTap < 1500 ? taps + 1 : 1;
    lastTap = now;
    if (taps < 7) {
      // 点到第 4 下才开始给提示，正常浏览版本号的人不会误触发。
      if (taps >= 4) showToast(`再点 ${7 - taps} 次…`, 'success');
      return;
    }
    taps = 0;
    const unlocked = Boolean(getSetting('danmaku.sendUnlocked'));
    const ok = await confirmDialog({
      title: unlocked ? '关闭实验功能' : '开启实验功能',
      text: unlocked
        ? '关闭后「弹幕与聊天区设置 → 允许发送弹幕」会重新隐藏，已经发出去的弹幕不受影响。'
        : '发送弹幕会以你的账号向直播间发出真实消息，内容会公开显示。发送过快或内容违规可能被平台限流、禁言甚至封禁，风险由你自己承担。解锁后还需要到「弹幕与聊天区设置」里手动打开开关；目前只有哔哩哔哩实现了发送接口，并且要求先登录。',
      okLabel: unlocked ? '关闭' : '我了解风险，解锁',
      danger: !unlocked,
    });
    if (!ok) return;
    setSetting('danmaku.sendUnlocked', !unlocked);
    // 关掉实验功能时一并关掉发送开关。
    if (unlocked) setSetting('danmaku.sendEnabled', false);
    showToast(
      unlocked ? '已关闭实验功能' : '已解锁：到「弹幕与聊天区设置」里打开「允许发送弹幕」',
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
  const updateGroup = document.createElement('div');
  updateGroup.className = 'settings-group';
  updateGroup.appendChild(createActionRow({
    icon: 'update',
    title: '检查更新',
    desc: '查询 GitHub 最新发布；有新版本时可查看说明并打开下载页',
    onClick: openUpdateDialog,
  }, ctx));
  appendSection(content, '版本更新', updateGroup);

  const stack = document.createElement('div');
  stack.className = 'settings-group';
  for (const [title, desc] of [
    ['协议层', '哔哩哔哩 / 斗鱼 / 虎牙 / 抖音 / 快手（Rust live_core）'],
    ['播放', 'mpegts.js · FLV over MSE / hls.js · HLS'],
    ['界面', 'HTML / CSS / ES Modules，无前端框架'],
    ['致敬', '界面与交互参考 dart_simple_live（xiaoyaocz）'],
  ]) {
    const row = document.createElement('div');
    row.className = 'setting-row';
    row.innerHTML = `<div class="setting-info"><div class="setting-title">${title}</div><div class="setting-desc">${desc}</div></div>`;
    stack.appendChild(row);
  }
  appendSection(content, '技术栈', stack);

  const links = document.createElement('div');
  links.className = 'settings-group';
  for (const config of [
    { icon: 'github', title: '项目主页', desc: '本项目的源码、更新日志与问题反馈', kind: 'external', onClick: () => api.openUrl(PROJECT_REPO) },
    { icon: 'github', title: '参考项目', desc: 'dart_simple_live（June6699 fork）—— 界面与五站取流实现来源', kind: 'external', onClick: () => api.openUrl(REFERENCE_REPO) },
    { icon: 'shield', title: '许可与致谢', desc: '协议层来源、第三方开源库与素材署名', onClick: (ctx) => openSection('licenses', ctx) },
    { icon: 'shield', title: '免责声明', desc: '数据来源、使用范围与责任边界', onClick: (ctx) => openSection('disclaimer', ctx) },
  ]) {
    links.appendChild(createActionRow(config, ctx));
  }
  appendSection(content, '源码与文档', links);

  // 免责声明、运行日志、重置设置都属于「应用」层面的杂项，收在这里。
  const maintenance = document.createElement('div');
  maintenance.className = 'settings-group';
  for (const config of [
    { icon: 'info', title: '运行日志', desc: '查看最近的记录；可关闭记录，出问题时复制或分享出来', onClick: () => openLogPanel() },
    {
      icon: 'refresh',
      title: '重置所有设置',
      desc: '恢复默认外观、播放、弹幕等选项；不会删除关注和观看记录',
      onClick: async (ctx) => {
        const ok = await confirmDialog({ title: '重置设置', text: '所有设置将恢复默认值，确定继续吗？', okLabel: '重置', danger: true });
        if (!ok) return;
        resetSettings();
        applyCustomTitlebar();
        // GPU 模式存在数据目录里，重置设置时一并回到自动。
        if (!IS_MOBILE) api.setGpuMode('auto').catch(() => {});
        applyTheme();
        showToast('已恢复默认设置', 'success');
        ctx.go('settings', {}, { replace: true });
      },
    },
    {
      icon: 'trash',
      title: '清除本机信息',
      desc: '删除登录、关注、历史、设置、统计、日志与缓存等全部本机数据',
      onClick: async () => {
        const ok = await confirmDialog({
          title: '清除本机信息',
          text: '将删除本机的登录状态、关注与标签、观看记录、搜索记录、屏蔽名单、分类书签、设置与皮肤包、设备信息、观看统计、运行日志、WebView Cookie 与缓存。此操作无法撤销，确定继续吗？',
          okLabel: '清除',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.clearLocalData();
        } catch (error) {
          showToast(`清除失败：${error}`, 'error');
          return;
        }
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('simple-live.') || key.startsWith('starveil.')) localStorage.removeItem(key);
        }
        // WebView 的浏览数据由后端异步清理，稍等再重载，回到首次启动状态。
        await new Promise((resolve) => setTimeout(resolve, 300));
        location.reload();
      },
    },
  ]) {
    maintenance.appendChild(createActionRow(config, ctx));
  }
  appendSection(content, '维护', maintenance);
}

/// 运行日志面板：查看最近 300 行、开关记录、切级别、复制 / 分享 / 打开目录、清空。
export function paintLicenses(content, ctx) {
  const intro = document.createElement('div');
  intro.className = 'tool-card';
  intro.innerHTML = `
    <p>Starveil 本身以 GPL-3.0 发布。下面列出的是本项目依赖或移植的上游项目，
       各自的授权不因本项目而改变。</p>
    <div class="pill-note">${icon('info', 16)}<div>直播平台的取流与弹幕均为各站私有接口，
      本项目没有从零逆向，协议实现移植自下面所列的开源项目。</div></div>`;
  appendSection(content, '授权说明', intro);

  const readmeGroup = document.createElement('div');
  readmeGroup.className = 'settings-group';
  readmeGroup.appendChild(createActionRow({
    icon: 'github',
    title: 'THANKS.md',
    desc: '仓库根目录的完整声明，含素材与免责说明',
    kind: 'external',
    onClick: () => api.openUrl(`${PROJECT_REPO}/blob/main/THANKS.md`),
  }, ctx));
  appendSection(content, '完整声明', readmeGroup);

  for (const [title, rows] of [
    ['协议层来源', LICENSE_UPSTREAM],
    ['开源库', LICENSE_LIBS],
  ]) {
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
    appendSection(content, title, group);
  }

  const assets = document.createElement('div');
  assets.className = 'tool-card';
  assets.innerHTML = `
    <p>「哔哩哔哩」「斗鱼」「虎牙」「抖音」「快手」等名称与图标是各公司的商标，
       本项目仅用于指示所对接的平台，与各公司无隶属或合作关系。</p>
    <p>抖音游戏分类的封面素材来自 dart_simple_live 的 DouyinGameArtwork，
       原始来源含 App Store / Steam / FLATICON 等，<b>仅限非商业使用</b>，不并入 GPL-3.0 授权。</p>
    <p>抖音列表接口的 a_bogus 签名与弹幕握手签名沿用 dart 版内置脚本，
       原作者声明为「仅供学习交流，禁止商业与违法用途」，著作权归原作者所有。</p>`;
  appendSection(content, '素材、商标与签名脚本', assets);
}

export function paintDisclaimer(content, ctx, repaint) {
  const scope = document.createElement('div');
  scope.className = 'tool-card';
  scope.innerHTML = `<p>本应用仅用于学习与技术研究，所有直播内容、弹幕与商标均归各平台及主播所有。应用不提供任何直播源，也不对内容的合法性、准确性作任何保证。</p>`;
  appendSection(content, '内容归属', scope);

  const duty = document.createElement('div');
  duty.className = 'tool-card';
  duty.innerHTML = `<p>请遵守所在地区的法律法规以及各直播平台的服务条款。因使用本应用产生的任何纠纷或损失，开发者不承担责任。</p>`;
  appendSection(content, '使用与责任', duty);

  const takedown = document.createElement('div');
  takedown.className = 'tool-card';
  takedown.innerHTML = `
    <p>如果你不希望自己的直播间被展示，请通过平台渠道联系下架；本应用不存储、不转播任何视频内容。</p>
    <div class="pill-note">${icon('shield', 16)}<div>继续使用即表示你已阅读并同意上述说明。</div></div>`;
  appendSection(content, '下架与联系', takedown);

  const group = document.createElement('div');
  group.className = 'settings-group';
  group.appendChild(createActionRow({
    icon: state.settings.disclaimerAccepted ? 'check' : 'info',
    title: state.settings.disclaimerAccepted ? '已阅读并同意' : '尚未确认',
    desc: '首次启动时会弹出确认窗口；点右侧图标重新记录同意状态',
    kind: 'run',
    onClick: () => {
      state.settings.disclaimerAccepted = true;
      state.settings.firstRun = false;
      localStorage.setItem('starveil.settings.v2', JSON.stringify(state.settings));
      showToast('已记录同意状态', 'success');
      repaint();
    },
  }, ctx, repaint));
  appendSection(content, '确认状态', group);
}
