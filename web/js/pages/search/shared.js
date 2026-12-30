// 搜索页共用：结果区的计数提示、失败空态与分组标题。
import { createEmptyState } from '../../ui/components/index.js';

/// 结果区开头的一行计数提示，正文由调用方接着挂。
export function paintSearchHint(body, html) {
  body.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'search-hint';
  head.innerHTML = html;
  body.appendChild(head);
}

/// 结果区整块失败：清空后只留一条可重试的空态。
export function paintSearchFailure(body, title, error, retry) {
  body.innerHTML = '';
  body.appendChild(
    createEmptyState({ iconName: 'info', title, text: String(error), actionLabel: '重试', onAction: retry, compact: true })
  );
}

/// 请求期间先保留旧内容；超过 delay 仍未返回再换成加载态，避免秒回时骨架闪一下。
export function showLoadingAfter(body, paintLoading, delay = 180) {
  let timer = 0;
  const run = () => {
    timer = 0;
    paintLoading();
  };
  if (!body.childElementCount) run();
  else timer = setTimeout(run, delay);
  return () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = 0;
  };
}

/// 分组标题：全平台搜索把主播与直播间分成两段。
export function createGroupTitle(text) {
  const head = document.createElement('h3');
  head.className = 'search-group-title';
  head.textContent = text;
  return head;
}
