// 启动后的静默更新检查：24 小时最多查询一次，有新版本时用统一提示条告知。
// 已查看或关闭的版本由提示条按 id 记在本机，不再重复提示。
import { api } from '../data/api/index.js';
import { publishNotice } from '../ui/components/index.js';

const CHECK_KEY = 'starveil.update-check.v1';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

function readCheckedAt() {
  try {
    const data = JSON.parse(localStorage.getItem(CHECK_KEY) || '{}');
    return Number(data.at) || 0;
  } catch {
    return 0;
  }
}

function writeCheckedAt(at) {
  try {
    localStorage.setItem(CHECK_KEY, JSON.stringify({ at }));
  } catch {
    /* 存储不可用时只在本次会话内限频 */
  }
}

/// 启动后延迟调用：有更新时发布提示条；查询失败只写日志。
export async function checkUpdateNotice() {
  const now = Date.now();
  if (now - readCheckedAt() < CHECK_INTERVAL_MS) return;
  writeCheckedAt(now);
  let info;
  try {
    info = await api.checkUpdate();
  } catch (error) {
    console.warn('静默检查更新失败', error);
    return;
  }
  if (!info?.has_update || !info.latest) return;
  publishNotice({
    id: `update:${info.latest}`,
    kind: 'feature',
    priority: 1,
    title: `发现新版本 ${info.latest}`,
    text: `当前版本 ${info.current}，可前往 GitHub 发布页下载更新。`,
    actionLabel: '打开下载页',
    onAction: () => {
      api.openUrl(info.url).catch((error) => console.warn('打开下载页失败', error));
    },
  });
}
