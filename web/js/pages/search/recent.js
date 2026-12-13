// 最近搜索：历史关键词列表、点击回填与一键清空。
import { clearSearchHistory, state } from '../../data/store/index.js';
import { escapeHtml } from '../../ui/components/index.js';
import { icon } from '../../ui/icons.js';

/// 最近搜索区：没有历史就什么都不画。
/// `onPick` 由调用方回填关键词并重搜，`onCleared` 由调用方重画空态。
export function paintRecent(body, { onPick, onCleared }) {
  if (!state.search.recent.length) return;
  const head = document.createElement('div');
  head.className = 'recent-head';
  head.innerHTML = `<h3>最近搜索</h3><button>清空</button>`;
  head.querySelector('button').addEventListener('click', () => {
    clearSearchHistory();
    onCleared();
  });
  body.appendChild(head);
  const list = document.createElement('div');
  list.className = 'recent-list';
  for (const keyword of state.search.recent) {
    const item = document.createElement('button');
    item.className = 'recent-item';
    item.innerHTML = `${icon('history', 14)}${escapeHtml(keyword)}`;
    item.addEventListener('click', () => onPick(keyword));
    list.appendChild(item);
  }
  body.appendChild(list);
}
