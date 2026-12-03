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

export function paintLink(content, ctx) {
  const card = document.createElement('div');
  card.className = 'tool-card';
  card.innerHTML = `
    <h3>直播间链接解析</h3>
    <p>粘贴哔哩哔哩、斗鱼、虎牙的直播间链接，或直接输入房间号，解析后进入直播间。</p>
    <input class="input" id="link-input" placeholder="粘贴直播间链接或输入房间号" />
    <div class="tool-actions">
      <button class="btn primary" id="link-go">${icon('link', 16)} 解析并进入</button>
    </div>
    <div id="link-result" style="margin-top:14px"></div>`;
  content.appendChild(card);
  const input = card.querySelector('#link-input');
  const result = card.querySelector('#link-result');
  const go = async () => {
    const value = input.value.trim();
    if (!value) return;
    result.innerHTML = '';
    try {
      const parsed = await api.resolveInput(state.platform, value);
      if (parsed?.is_short_link) {
        result.innerHTML = `<div class="pill-note">${icon('info', 16)}<div>短链接需要先展开，请粘贴完整直播间地址。</div></div>`;
        return;
      }
      if (!parsed?.platform || !parsed?.room_id) {
        result.innerHTML = `<div class="pill-note">${icon('info', 16)}<div>没有识别出房间号，请检查链接。</div></div>`;
        return;
      }
      result.innerHTML = `
        <div class="pill-note" style="align-items:center">
          <img class="platform-img" src="assets/${parsed.platform}.png" width="22" height="22" alt="" />
          <div style="flex:1">识别为 <b>${escapeHtml(PLATFORM_META[parsed.platform]?.name || parsed.platform)}</b> · 房间号 <b>${escapeHtml(parsed.room_id)}</b></div>
          <button class="btn small primary" id="link-open">进入直播间</button>
        </div>`;
      result.querySelector('#link-open').addEventListener('click', () => ctx.openRoom(parsed.platform, parsed.room_id));
    } catch (error) {
      result.innerHTML = `<div class="page-error"><span>解析失败：${escapeHtml(error)}</span></div>`;
    }
  };
  card.querySelector('#link-go').addEventListener('click', go);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') go();
  });
  setTimeout(() => input.focus(), 60);
}
