// 文件导出：桌面走另存对话框或浏览器下载，安卓交给原生写入「下载/Starveil」。

import { api } from '../../data/api/index.js';
import { IS_MOBILE } from '../../core/platform.js';
import { showToast } from './feedback.js';

/// 导出 JSON 文件，返回 `{ ok, where }`；`where` 是安卓上的落盘位置。
export async function saveJsonFile(filename, payload) {
  const text = JSON.stringify(payload, null, 2);
  if (IS_MOBILE) {
    try {
      return { ok: true, where: await api.saveExportFile(filename, text) };
    } catch (error) {
      showToast(`导出失败：${String(error?.message || error)}`, 'error');
      return { ok: false };
    }
  }
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'JSON 备份', accept: { 'application/json': ['.json'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
      return { ok: true };
    } catch (error) {
      if (error?.name === 'AbortError') return { ok: false };
      // 某些 WebView 不允许 File System Access，回退到下载。
    }
  }
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return { ok: true };
}
