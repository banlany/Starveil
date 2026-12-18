// 关注列表的单独导入导出：只有关注，不含设置、记录与 Cookie。
import { api } from '../../data/api/index.js';
import { applyTheme, loadFollow, loadLogin } from '../../data/store/index.js';
import { saveJsonFile, showToast } from '../../ui/components/index.js';
import { importData } from '../../sync/bundle/index.js';

export async function exportFollow() {
  // 只导出关注列表：设置、观看记录与登录 Cookie 走设置页的完整备份，
  // 这里夹带的话，文件一分享出去账号就跟着走了。
  const data = {
    version: 1,
    exportedAt: new Date().toISOString(),
    follows: loadFollow(),
  };
  const filename = `starveil-follows-${new Date().toISOString().slice(0, 10)}.json`;
  const saved = await saveJsonFile(filename, data);
  if (saved.ok) showToast(saved.where ? `已导出到 ${saved.where}` : '已导出关注列表', 'success');
}

export function importFollow(after) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      // 走 importData，与设置页导入同一条路；两种导出格式都支持。
      const summary = await importData(data);
      for (const platform of summary.accounts || []) {
        const login = loadLogin(platform);
        if (login?.cookie) await api.setCookie(platform, login.cookie).catch(() => {});
      }
      applyTheme();
      const parts = [`关注 ${summary.follows} 个`];
      if (summary.history) parts.push(`记录 ${summary.history} 条`);
      if (summary.accounts?.length) parts.push(`${summary.accounts.length} 个平台登录`);
      showToast(`导入完成：${parts.join('，')}`, 'success');
      after?.();
    } catch (error) {
      showToast(`导入失败：${error?.message || error}`, 'error');
    }
  });
  input.click();
}
