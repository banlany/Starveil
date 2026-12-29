// 「同步内容」：局域网与 WebDAV 打包时带哪些数据。
import { appendSection, escapeHtml, getSetting, icon, setSetting, createSwitchRow } from '../pages/settings/shared.js';

// 开关：默认随包同步的项 defaultOff 为 false。
const CONTENT_TOGGLES = [
  { key: 'includeFollows', label: '同步关注与书签' },
  { key: 'includeHistory', label: '同步观看记录与统计' },
  { key: 'includeDanmaku', label: '同步弹幕显示设置' },
  { key: 'includeShield', label: '同步弹幕屏蔽词' },
  { key: 'includeBlocked', label: '同步屏蔽主播' },
  { key: 'includeAppearance', label: '同步皮肤与高级外观' },
  { key: 'includeAccounts', label: '同步登录信息（Cookie）', defaultOff: true },
];

export function paintSyncContent(content, repaint) {
  const scope = getSetting('sync', {}) || {};

  const card = document.createElement('div');
  card.className = 'tool-card';
  card.innerHTML = `
    <p>决定「局域网同步」推送配置与「WebDAV 同步」打包时带哪些数据。同步包使用 v3 紧凑格式并以 gzip 压缩，
       旧版 v2 包仍可导入。本机备份是导出到自己磁盘上的文件，始终包含全部内容，不受这里影响。</p>
    <div class="sync-form">
      <div class="sync-toggles"></div>
    </div>
    <div id="sync-inc-note"></div>
    <div id="sync-inc-warn"></div>`;
  appendSection(content, '同步内容', card);

  const toggles = card.querySelector('.sync-toggles');
  for (const item of CONTENT_TOGGLES) {
    // 登录信息默认不随包走：泄露代价最高，要用户主动打开。
    const checked = scope[item.key] === undefined ? !item.defaultOff : Boolean(scope[item.key]);
    toggles.appendChild(
      createSwitchRow({
        id: `sync-inc-${item.key.replace(/^include/, '').toLowerCase()}`,
        title: item.label,
        checked,
        onToggle: (next) => {
          setSetting(`sync.${item.key}`, next);
          repaint();
        },
      })
    );
  }

  const note = card.querySelector('#sync-inc-note');
  const stateOf = (key, defaultOff = false) =>
    scope[key] === undefined ? !defaultOff : Boolean(scope[key]);
  const paintScopeNote = () => {
    const lines = [];
    if (!stateOf('includeFollows')) lines.push('关注与书签不随包同步：对端保持自己的关注列表与分类书签。');
    if (!stateOf('includeDanmaku')) lines.push('弹幕显示设置不随包同步：对端保持自己的字号、速度与渲染档位。');
    if (!stateOf('includeShield')) lines.push('屏蔽词不随包同步：对端保持自己的屏蔽开关与词表。');
    if (!stateOf('includeBlocked')) lines.push('屏蔽主播不随包同步：对端保持自己的屏蔽名单。');
    if (!stateOf('includeAppearance')) lines.push('外观不随包同步：对端保持自己的皮肤、明暗、主题色与高级外观。');
    note.innerHTML = lines
      .map((text) => `<div class="pill-note">${icon('info', 16)}<div>${escapeHtml(text)}</div></div>`)
      .join('');
  };
  paintScopeNote();

  const warn = card.querySelector('#sync-inc-warn');
  const paintWarn = (on) => {
    if (!on) {
      warn.innerHTML = '';
      return;
    }
    warn.innerHTML = `<div class="pill-note warn">${icon('info', 16)}<div>
      登录 Cookie 会写进同步包：WebDAV 上那份 JSON 谁拿到都能用，
      同一 Wi-Fi 下任何知道你地址的人也能从局域网同步端口<b>整包拉走</b>。
      只在完全信任的网络与网盘上用。</div></div>`;
  };
  paintWarn(stateOf('includeAccounts', true));
}
