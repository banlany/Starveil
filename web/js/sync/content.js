// 「同步内容」：局域网与 WebDAV 打包时带哪些数据。
import { appendSection, bundleManifestNote, getSetting, icon, setSetting, createSwitchRow } from '../pages/settings/shared.js';

// 开关：默认随包同步的项 defaultOff 为 false。
const CONTENT_TOGGLES = [
  { key: 'includeFollows', label: '同步关注与书签' },
  { key: 'includeHistory', label: '同步观看记录与统计' },
  { key: 'includeDanmaku', label: '同步弹幕显示设置' },
  { key: 'includeShield', label: '同步弹幕屏蔽词' },
  { key: 'includeBlocked', label: '同步屏蔽主播与分区' },
  { key: 'includeAppearance', label: '同步皮肤与高级外观' },
  { key: 'includeAccounts', label: '同步登录信息（Cookie）', defaultOff: true },
];

export function paintSyncContent(content, repaint) {
  const scope = getSetting('sync', {}) || {};

  const card = document.createElement('div');
  card.className = 'tool-card';
  card.innerHTML = `
    <p>决定「局域网同步」推送配置与「WebDAV 同步」打包时带哪些数据。本机备份始终包含全部内容，不受这里影响。</p>
    <div class="sync-form">
      <div class="sync-toggles"></div>
    </div>
    <div id="sync-inc-warn"></div>
    <div id="sync-inc-note"></div>`;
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

  card.querySelector('#sync-inc-note').innerHTML = bundleManifestNote();

  const warn = card.querySelector('#sync-inc-warn');
  const accountsOn = scope.includeAccounts === undefined ? false : Boolean(scope.includeAccounts);
  if (accountsOn) {
    warn.innerHTML = `<div class="pill-note warn">${icon('info', 16)}<div>
      登录 Cookie 会写进同步包：WebDAV 上拿到文件就能用，推送给对方也会带过去。
      只在信任的网盘与设备上打开。</div></div>`;
  }
}
