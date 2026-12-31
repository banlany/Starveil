// 本机备份：导出整份 JSON 到磁盘，导入回来覆盖同名类别。
import {
  appendSection,
  buttonHtml,
  collectAccounts,
  describeImport,
  icon,
  loadFollow,
  loadSearchHistory,
  loadStats,
  pickJsonFile,
  saveJsonFile,
  state,
  showToast,
} from '../pages/settings/shared.js';
import { loadBlocked, loadBlockedAreas } from '../cards/blocked.js';
import { applyImport } from './bundle/index.js';
import { failureReason, paintNote } from './notes.js';

export function paintBackup(content) {
  const backup = document.createElement('div');
  backup.className = 'tool-card';
  backup.innerHTML = `
    <p>导出设置、关注列表、分类书签、屏蔽主播与分区、观看记录、搜索历史、观看统计与登录信息为一个 JSON 文件，
       换机器或重装时导入恢复。</p>
    <div class="tool-actions">
      ${buttonHtml({ label: '导出备份', variant: 'primary', icon: 'upload', iconSize: 16, id: 'sync-export' })}
      ${buttonHtml({ label: '导入备份', icon: 'download', iconSize: 16, id: 'sync-import' })}
    </div>
    <div id="import-report"></div>`;
  const backupNote = document.createElement('div');
  backupNote.className = 'pill-note';
  backupNote.innerHTML = `${icon('info', 16)}<div>备份文件存在自己的磁盘上，含<b>登录 Cookie 与 WebDAV 口令</b>（同步包不含这两项）。
      数据平时只存在本机；导入按合并处理，关注、书签、观看记录与统计两边独有的都保留。</div>`;
  backup.appendChild(backupNote);
  appendSection(content, '本机数据备份', backup);

  backup.querySelector('#sync-export').addEventListener('click', async () => {
    const payload = {
      version: 2,
      app: 'Starveil',
      exportedAt: new Date().toISOString(),
      settings: state.settings,
      // 走 store 读取，避免坏数据导致导出无反应。
      follows: loadFollow(),
      history: state.history,
      // 备份与同步包都带上这两项，否则换机后统计面板为空。
      search: loadSearchHistory(),
      stats: await loadStats(),
      // 本机备份始终是完整的一份：屏蔽名单不受「同步内容」开关影响。
      blocked: loadBlocked(),
      blockedAreas: loadBlockedAreas(),
      // 登录信息（Cookie）一并导出，换机后导入即可恢复登录态。
      accounts: collectAccounts(),
    };
    const filename = `starveil-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const saved = await saveJsonFile(filename, payload);
    if (saved.ok) showToast(saved.where ? `备份已导出到 ${saved.where}` : '备份已导出', 'success');
  });
  backup.querySelector('#sync-import').addEventListener('click', () => pickJsonFile(runImport));

  const report = backup.querySelector('#import-report');

  async function runImport(file) {
    try {
      const summary = await applyImport(JSON.parse(await file.text()));
      paintNote(report, `${describeImport(summary)}，正在重新载入…`, 'success');
      setTimeout(() => location.reload(), 900);
    } catch (error) {
      paintNote(report, `导入失败：${failureReason(error)}`, 'error');
    }
  }
}
