// 设置页分区共用：外部依赖重导出 + 共享常量与工具。

export { api, formatCount, formatOnline, listFonts, roomUrl } from '../../data/api/index.js';
export { statsView, applySkin, applyTheme, currentAccentValue, currentSkin, clearHistory, clearLogin, clearStats, collectAccounts, HISTORY_LIMIT, STATS_RANGES, ACCOUNT_PLATFORMS, getSetting, loadFollow, loadLogin, loginHealth, loadSearchHistory, loadStats, resetSettings, saveLogin, setAccent, setOverride, setSetting, skinAccentValue, state } from '../../data/store/index.js';
export { icon, PLATFORM_META, platformAsset } from '../../ui/icons.js';
export { SKINS, accentForMode, skinAccents, skinAllowsAccent, skinAllowsFont, skinAllowsOverrides, skinModes, DEFAULT_SKIN_ID } from '../../theme/registry.js';
export { OVERRIDE_GROUPS, formatOverride } from '../../theme/overrides.js';
export { addEnterClass } from '../../core/motion.js';
export { installSkinPack, removeSkinPack, templatePack } from '../../theme/pack.js';
export { buildBundle, bundleManifest, importData } from '../../sync/bundle/index.js';
export { DANMAKU_PRESETS, FPS_OPTIONS, PERF_OPTIONS, RENDERER_OPTIONS, DANMAKU_SPEED_OPTIONS, TEX_CACHE_OPTIONS, PERF_MAP, RENDERER_MAP, FPS_MAP, TEX_CACHE_MAP } from '../../danmaku/config.js';
export { BUFFER_PRESETS } from '../../player/buffer.js';
export { IS_MOBILE } from '../../core/platform.js';
export { openFontPicker, fontLabelOf } from '../../ui/font-picker.js';
export { avatarHtml, bindImageFallback, buttonHtml, confirmDialog, createEmptyState, escapeHtml, openMenu, openModal, promptDialog, createRoomGrid, saveJsonFile, showToast, createLoadMore } from '../../ui/components/index.js';
import { api } from '../../data/api/index.js';
import { getSetting, loadLogin } from '../../data/store/index.js';
import { bundleManifest, importData } from '../../sync/bundle/index.js';
import { escapeHtml } from '../../ui/components/index.js';
import { icon, PLATFORM_META } from '../../ui/icons.js';

// 兜底版本号，与 tauri.conf.json 一致；运行时优先用 app.getVersion()。
export const FALLBACK_VERSION = '0.13.0';
// 本项目自己的仓库（「设置 → 开源主页」与关于页的「项目主页」都指向这里）。
export const PROJECT_REPO = 'https://github.com/banlany/Starveil';
// 参考项目（原版 dart_simple_live 的 fork），保留在关于页作为致敬入口。
export const REFERENCE_REPO = 'https://github.com/June6699/dart_simple_live';

/// 档位数组转成 { 值: 文案 }；当前值不在档位里时补一项。
function presetMap(key, values, format) {
  const list = [...values];
  const current = Number(getSetting(key));
  if (Number.isFinite(current) && !list.includes(current)) {
    list.push(current);
    list.sort((a, b) => a - b);
  }
  return Object.fromEntries(list.map((value) => [value, format(value)]));
}

/// 弹幕数值项统一用预设下拉，与直播间「设置」页签共用 DANMAKU_PRESETS。
export function createPresetRow(key, title, values, format, desc = '') {
  return { type: 'select', key, title, desc, numeric: true, valueMap: presetMap(key, values, format) };
}
export const SETTINGS_GROUPS = [
  {
    label: '通用',
    items: [
      { key: 'appearance', icon: 'moon', label: '外观设置' },
      { key: 'home', icon: 'home', label: '主页设置' },
    ],
  },
  {
    label: '直播',
    items: [
      { key: 'playback', icon: 'player', label: '播放与直播' },
      { key: 'danmaku', icon: 'sliders', label: '弹幕与聊天区设置' },
      { key: 'follow', icon: 'follow', label: '关注设置' },
      { key: 'link', icon: 'parse', label: '链接解析' },
    ],
  },
  {
    label: '数据',
    items: [
      { key: 'history', icon: 'history', label: '观看记录' },
      { key: 'blocked', icon: 'ban', label: '屏蔽设置' },
      { key: 'account', icon: 'account', label: '账号管理' },
      { key: 'sync', icon: 'sync', label: '数据同步' },
    ],
  },
  {
    label: '应用',
    items: [
      { key: 'other', icon: 'settings', label: '其他设置' },
      { key: 'about', icon: 'info', label: '关于 Starveil' },
    ],
  },
];

// 许可与免责声明挂在「关于」下面，两栏里高亮停在父项。
export const SECTION_PARENT = { licenses: 'about', disclaimer: 'about' };

// 两栏布局里切换右侧分区的入口，由 settings.js 渲染时注册；单栏没有这个函数。
let wideSectionSelector = null;

/// 注册 / 清除两栏模式的分区切换函数。
export function setWideSectionSelector(selector) {
  wideSectionSelector = selector;
}

/// 打开某个分区：两栏时只换右侧内容，单栏时整页换成该分区。
/// 进入分区：单栏压一层返回栈，两栏直接换右侧内容。
/// 许可与免责声明的上一级是「关于」，由 SECTION_PARENT 给出。
export function openSection(key, ctx) {
  if (wideSectionSelector && ctx.route() === 'settings') {
    wideSectionSelector(key);
    return;
  }
  ctx.go('settings', { section: key });
}

export const DETAIL_TITLES = {
  history: '观看记录',
  blocked: '屏蔽设置',
  account: '账号管理',
  sync: '数据同步',
  link: '链接解析',
  appearance: '外观设置',
  home: '主页设置',
  playback: '播放与直播',
  danmaku: '弹幕与聊天区设置',
  follow: '关注设置',
  other: '其他设置',
  disclaimer: '免责声明',
  licenses: '许可与致谢',
  about: '关于 Starveil',
};
/// 字节数转可读大小，小于 1 KB 用「字节」。
export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} 字节`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

/// 动作行分类：page 进应用内页面或弹窗，external 打开外链或系统对话框，run 立即执行。
function actionKind(config) {
  return config.kind === 'external' || config.kind === 'run' ? config.kind : 'page';
}

/// 把动作接到行上：page 整行可点，其余只在右侧那块响应点击。
export function bindActionRow(row, control, config, ctx, repaint, value) {
  const kind = actionKind(config);
  if (kind === 'page') {
    if (value) control.appendChild(value);
    control.insertAdjacentHTML('beforeend', `<span class="chev">${icon('chevron', 17)}</span>`);
    row.classList.add('clickable');
    row.addEventListener('click', () => config.onClick?.(ctx, repaint, value));
    return;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'row-action';
  button.title = config.title;
  button.setAttribute('aria-label', config.title);
  if (value) button.appendChild(value);
  // actionIcon 覆盖右侧图标：导入导出这类动作用上下箭头，比外链的方框更贴合语义。
  button.insertAdjacentHTML('beforeend', icon(config.actionIcon || (kind === 'external' ? 'external' : 'run'), 20));
  button.addEventListener('click', () => config.onClick?.(ctx, repaint, value));
  control.appendChild(button);
}

/// 只有标题、描述与一个动作的行，关于页这类区块直接用它。
export function createActionRow(config, ctx, repaint) {
  const row = document.createElement('div');
  row.className = 'setting-row';
  row.innerHTML = `<div class="setting-info">
    <div class="setting-title">${config.icon ? `<span class="row-icon">${icon(config.icon, 20)}</span>` : ''}${escapeHtml(config.title)}</div>
    ${config.desc ? `<div class="setting-desc">${escapeHtml(config.desc)}</div>` : ''}
  </div>`;
  const control = document.createElement('div');
  control.className = 'setting-control';
  row.appendChild(control);
  bindActionRow(row, control, config, ctx, repaint, null);
  return row;
}

/// 开关按钮：全应用唯一的开关 DOM（role=switch + aria-checked）。
/// 点击先翻转状态再交给 `onToggle`；它返回 false 表示作废（取消确认），状态回滚。
export function createSwitchButton({ id = '', checked = false, disabled = false, onToggle }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'switch';
  if (id) button.id = id;
  button.setAttribute('role', 'switch');
  button.setAttribute('aria-checked', String(Boolean(checked)));
  if (disabled) button.disabled = true;
  button.addEventListener('click', async () => {
    const next = button.getAttribute('aria-checked') !== 'true';
    button.setAttribute('aria-checked', String(next));
    if ((await onToggle?.(next)) === false) button.setAttribute('aria-checked', String(!next));
  });
  return button;
}

/// 开关行：标题（可带描述）在左、开关在右。设置页与数据同步页共用同一份 DOM。
export function createSwitchRow({ id = '', title, desc = '', icon: iconName = '', tag = '', checked = false, disabled = false, onToggle }) {
  const row = document.createElement('div');
  row.className = `setting-row${disabled ? ' is-disabled' : ''}`;
  row.innerHTML = `<div class="setting-info">
    <div class="setting-title">${iconName ? `<span class="row-icon">${icon(iconName, 20)}</span>` : ''}${escapeHtml(title)}${tag ? `<span class="tag">${escapeHtml(tag)}</span>` : ''}</div>
    ${desc ? `<div class="setting-desc">${escapeHtml(desc)}</div>` : ''}
  </div>`;
  const control = document.createElement('div');
  control.className = 'setting-control';
  control.appendChild(createSwitchButton({ id, checked, disabled, onToggle }));
  row.appendChild(control);
  return row;
}

/// 单选行：标题（可带色点、描述与补充说明）在左、圆形标记在右。
/// `locked` 为真时只做展示，不响应点击；`dot` 是标题前的标记 HTML（如皮肤的色点）。
/// 选项行由 `createRadioGroup()` 产出，一般不单独使用：选项更矮、左侧缩进、彼此不画分隔线。
export function createRadioRow({ title, desc = '', meta = '', dot = '', checked = false, locked = false, onPick }) {
  const row = document.createElement('div');
  row.className = `setting-row is-option${locked ? '' : ' clickable'}`;
  row.setAttribute('role', 'radio');
  row.setAttribute('aria-checked', String(Boolean(checked)));
  row.innerHTML = `<div class="setting-info">
    <div class="setting-title">${dot}${escapeHtml(title)}</div>
    ${desc ? `<div class="setting-desc">${escapeHtml(desc)}</div>` : ''}
    ${meta ? `<div class="setting-meta">${escapeHtml(meta)}</div>` : ''}
  </div>`;
  const control = document.createElement('div');
  control.className = 'setting-control';
  const mark = document.createElement('span');
  mark.className = `radio${checked ? ' checked' : ''}`;
  mark.innerHTML = icon('check', 15, 'radio-check');
  control.appendChild(mark);
  row.appendChild(control);
  if (!locked) {
    row.tabIndex = 0;
    const pick = () => onPick?.();
    row.addEventListener('click', pick);
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      pick();
    });
  }
  return row;
}

/// 一组内容前面加一行组名：既说明这一组讲什么，也撑开与上一组的距离。
/// 所有分区都用「组名 + 块 + 行」，块是 `.settings-group` 或 `.tool-card`。
export function appendSection(content, label, node) {
  const heading = document.createElement('div');
  heading.className = 'settings-group-label';
  heading.textContent = label;
  content.appendChild(heading);
  content.appendChild(node);
  return node;
}

/// 单选组：父行显示当前取值，全部选项在父行下面展开。
/// 父行相当于一个设置行，选项是它的子行；组名仍由分区在卡片外给出。
/// `options` 每项为 `{ label, desc?, meta?, dot?, checked?, onPick? }`，`locked` 为真时整组只做展示。
export function createRadioGroup({ title, value = '', locked = false, options = [] }) {
  const fragment = document.createDocumentFragment();
  const parent = document.createElement('div');
  parent.className = 'setting-row is-radio-parent';
  parent.innerHTML = `<div class="setting-info">
    <div class="setting-title">${escapeHtml(title)}</div>
  </div>`;
  const control = document.createElement('div');
  control.className = 'setting-control';
  // 选项已经全部展开，父行不需要箭头：那是下拉框的语义，会让人以为还能收起。
  control.innerHTML = `<span class="value-text">${escapeHtml(value)}</span>`;
  parent.appendChild(control);
  fragment.appendChild(parent);
  for (const option of options) {
    fragment.appendChild(
      createRadioRow({
        title: option.label,
        desc: option.desc || '',
        meta: option.meta || '',
        dot: option.dot || '',
        checked: Boolean(option.checked),
        locked,
        onPick: option.onPick,
      })
    );
  }
  return fragment;
}

/// 规整为 `#rrggbb`，接受 `#RGB` / `#RRGGBB` / 无 `#`，无法识别时返回 null。
export function normalizeHex(input) {
  const raw = String(input || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw.split('').map((ch) => ch + ch).join('')}`.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) return `#${raw.toLowerCase()}`;
  return null;
}

/// 毫秒转成「2 小时 13 分」，最大单位为小时。
export function formatWatchTime(ms) {
  const seconds = Math.round((Number(ms) || 0) / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes ? `${hours} 小时 ${restMinutes} 分` : `${hours} 小时`;
}

/// 同步包范围说明，清单取自 bundleManifest()，每次现算。
export function bundleManifestNote() {
  const scope = bundleManifest();
  const list = (items) => items.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  return `<div class="pill-note">${icon('info', 16)}<div>
    <b>同步包包含</b><ul class="bundle-scope">${list(scope.included)}</ul>
    <b>不会同步（跟设备或凭据绑定）</b><ul class="bundle-scope">${list(scope.excluded)}</ul>
  </div></div>`;
}

/// 选一个本地 JSON 文件，交给回调处理。
export function pickJsonFile(onPick) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) onPick(file);
  });
  input.click();
}

/// 把导入摘要翻成一句人话。
export function describeImport(summary) {
  // 0 条的项不列。
  const parts = [];
  if (summary.follows) parts.push(`关注 ${summary.follows} 个`);
  if (summary.history) parts.push(`观看记录 ${summary.history} 条`);
  if (summary.search) parts.push(`搜索历史 ${summary.search} 条`);
  if (summary.favorites) parts.push(`分类书签 ${summary.favorites} 个`);
  if (summary.blocked) parts.push(`屏蔽主播 ${summary.blocked} 位`);
  if (summary.stats) parts.push(`观看统计 ${summary.stats} 个主播`);
  if (summary.settings) parts.push(`设置 ${summary.settings} 项`);
  if (summary.accounts?.length) parts.push(`登录 ${summary.accounts.length} 个平台`);
  // `skin` 这个键不是平台，单独说一句，别混进「尚未支持该平台」里。
  const skipped = Object.entries(summary.skipped || {}).filter(([key]) => key !== 'skin');
  if (skipped.length) {
    parts.push(`跳过 ${skipped.map(([platform, count]) => `${PLATFORM_META[platform]?.name || platform} ${count} 条`).join('、')}（尚未支持该平台）`);
  }
  if (summary.skipped?.skin) parts.push('本机没装包里的皮肤，已保留原皮肤');
  if (summary.truncated) parts.push(`超出上限丢弃 ${summary.truncated} 条`);
  return `导入完成：${parts.length ? parts.join('，') : '没有可导入的内容'}`;
}

/// 同步包内容摘要，用于覆盖确认弹窗。
export function describeBundleContents(bundle) {
  const parts = [];
  if (bundle.follow?.length) parts.push(`关注 ${bundle.follow.length} 个`);
  if (bundle.history?.length) parts.push(`观看记录 ${bundle.history.length} 条`);
  if (bundle.search?.length) parts.push(`搜索历史 ${bundle.search.length} 条`);
  if (bundle.categoryFavorites?.length) parts.push(`分类书签 ${bundle.categoryFavorites.length} 个`);
  if (bundle.blocked?.length) parts.push(`屏蔽主播 ${bundle.blocked.length} 位`);
  const rooms = bundle.stats?.rooms ? Object.keys(bundle.stats.rooms).length : 0;
  if (rooms) parts.push(`观看统计 ${rooms} 个主播`);
  const accounts = bundle.accounts ? Object.keys(bundle.accounts).length : 0;
  if (accounts) parts.push(`登录信息 ${accounts} 个平台`);
  if (bundle.settings) parts.push(bundle.settings.appearance ? '设置一整份' : '设置（不含外观）');
  if (!parts.length) return '（空包）';
  return parts.join('、');
}

/// 导入数据并把 Cookie 注回后端；文件导入、WebDAV、局域网三条路共用。
/// `mode` 决定多条目数据怎么落地（`merge` 取并集 / `replace` 整份替换），文件与 WebDAV 用缺省的合并。
export async function applyImport(data, mode = 'merge') {
  const summary = await importData(data, mode);
  for (const platform of summary.accounts || []) {
    const login = loadLogin(platform);
    if (login?.cookie) await api.setCookie(platform, login.cookie).catch(() => {});
  }
  return summary;
}

/// 把 WebDAV 的目录地址与文件名拼成完整 URL，容忍多写/少写斜杠。
export function webdavUrl(config) {
  const base = String(config.url || '').trim();
  if (!base) throw new Error('请先填写 WebDAV 服务器地址');
  const path = String(config.path || 'starveil-sync.json').trim().replace(/^\/+/, '');
  return base.endsWith('/') ? `${base}${path}` : `${base}/${path}`;
}

export const LICENSE_UPSTREAM = [
  ['dart_simple_live', 'xiaoyaocz · GPL-3.0', '界面与交互的参照物'],
  ['simple_live_core', 'xiaoyaocz · GPL-3.0', '三站取流与弹幕协议的主要来源'],
  ['AllLive', 'AllLive', '多平台聚合的早期思路'],
  ['simple-live-kuaishou', 'xuanxuan123xuan', '快手取流与弹幕的来源'],
];

export const LICENSE_LIBS = [
  ['Tauri 2', 'MIT / Apache-2.0', '桌面外壳与 IPC'],
  ['mpegts.js 4.2.8', 'Apache-2.0', 'FLV 解封装 + MSE 播放'],
  ['hls.js 1.x', 'Apache-2.0', 'HLS（m3u8）播放'],
  ['CryptoJS', 'MIT', '斗鱼 / 抖音签名计算'],
  ['douyin-sign.js', '字节跳动 webmssdk（仅本地随包，非商用）', '抖音弹幕握手签名'],
  ['qrcode', 'MIT', '扫码登录二维码'],
  ['reqwest / tungstenite / rustls', 'MIT / Apache-2.0', 'HTTP 与弹幕 WebSocket'],
  ['serde / brotli / flate2 / md5', 'MIT / Apache-2.0', '序列化与签名工具'],
];
