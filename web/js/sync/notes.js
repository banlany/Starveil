// 同步页的提示条与按钮忙碌态。
import { escapeHtml, icon } from '../pages/settings/shared.js';

const NOTE_TONE = {
  error: { cls: ' error', icon: 'info' },
  warn: { cls: ' warn', icon: 'info' },
  success: { cls: ' success', icon: 'check' },
  pending: { cls: ' pending', icon: 'refresh' },
};

/// 页内结果提示：失败红、警告黄、成功绿、进行中转圈，说明类用默认底色。
export function paintNote(container, text, tone = 'info') {
  const { cls, icon: name } = NOTE_TONE[tone] || { cls: '', icon: 'info' };
  container.innerHTML = `<div class="pill-note${cls}">${icon(name, 16)}<div>${escapeHtml(text)}</div></div>`;
}

/// 请求期间禁用按钮并显示转圈图标，返回后恢复原文案。
export async function withBusy(button, label, task) {
  const html = button.innerHTML;
  button.disabled = true;
  button.classList.add('is-loading');
  button.innerHTML = `${icon('refresh', 16)} ${label}`;
  try {
    return await task();
  } finally {
    button.disabled = false;
    button.classList.remove('is-loading');
    button.innerHTML = html;
  }
}

/// 异常转一句可读原因：去掉 Error 前缀，把请求库与 JSON 解析的原文换成直白说法。
export function failureReason(error) {
  const raw = String(error?.message ?? error ?? '').replace(/^Error:\s*/, '');
  if (!raw) return '未知错误';
  if (/is not valid JSON|Unexpected token/i.test(raw)) return '内容不是 JSON';
  if (/error sending request|error trying to connect|dns error|connection refused/i.test(raw)) {
    const url = raw.match(/https?:\/\/[^\s)）：，。]+/)?.[0];
    return url ? `连不上 ${url}，检查地址与网络` : '连不上服务器，检查地址与网络';
  }
  if (/timed? ?out/i.test(raw)) return '等待响应超时';
  return raw;
}
