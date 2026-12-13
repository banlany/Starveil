// 关键词屏蔽的编辑弹窗：设置页与直播间的设置面板共用同一份数据。
// 数据仍是 `state.settings.danmaku.blockKeywords`，一行一个关键词。
import { icon } from './icons.js';
import { state, saveSettings } from '../data/store/index.js';
import { buttonHtml, confirmDialog, escapeHtml, openModal, showToast } from './components/index.js';

/// 当前屏蔽词：按行拆开，去掉空行与首尾空白。
export function blockKeywordsOf() {
  return String(state.settings.danmaku.blockKeywords || '')
    .split('\n')
    .map((text) => text.trim())
    .filter(Boolean);
}

/// 打开编辑弹窗。onChange 在列表变化与关闭时收到最新的关键词数组，
/// 入口行用它刷新「未设置 / N 个」。
export function openBlockKeywordsDialog({ onChange } = {}) {
  const body = document.createElement('div');
  body.className = 'block-dialog';
  body.innerHTML = `
    <div class="block-add">
      <input class="block-input" type="text" autocomplete="off" spellcheck="false" placeholder="输入要屏蔽的关键词" />
      ${buttonHtml({ label: '添加', variant: 'primary', small: true, icon: 'plus', iconSize: 14, className: 'block-add-btn' })}
    </div>
    <p class="block-hint">弹幕内容包含其中任意一个词就不显示在画面上。</p>
    <div class="block-list"></div>
    <p class="block-count"></p>`;

  const input = body.querySelector('.block-input');
  const list = body.querySelector('.block-list');
  const count = body.querySelector('.block-count');
  // 没有关键词时「一键清空」没有意义，开窗后由 syncClear 隐藏。
  let clearButton = null;

  function paint() {
    const items = blockKeywordsOf();
    count.textContent = items.length ? `已添加 ${items.length} 个关键词` : '';
    list.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'block-empty';
      empty.textContent = '在上面的输入框里输入关键词，按回车或点「添加」';
      list.appendChild(empty);
    } else {
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'block-row';
        row.innerHTML = `<span>${escapeHtml(item)}</span><button class="block-remove" title="移除">${icon('close', 13)}</button>`;
        row.querySelector('.block-remove').addEventListener('click', () => {
          write(blockKeywordsOf().filter((text) => text !== item));
        });
        list.appendChild(row);
      }
    }
    if (clearButton) clearButton.hidden = !items.length;
  }

  function write(items) {
    state.settings.danmaku.blockKeywords = items.join('\n');
    saveSettings();
    paint();
    onChange?.(items);
  }

  function add() {
    const value = String(input.value || '').trim();
    if (!value) {
      input.focus();
      return;
    }
    const items = blockKeywordsOf();
    input.value = '';
    if (items.includes(value)) {
      showToast('这个关键词已经在列表里');
      input.focus();
      return;
    }
    write([...items, value]);
    input.focus();
  }

  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  });
  body.querySelector('.block-add-btn').addEventListener('click', add);

  const { panel } = openModal({
    title: '关键词屏蔽',
    width: 420,
    body,
    actions: [
      {
        label: '一键清空',
        kind: 'ghost',
        close: false,
        // 返回 false 让清空按钮不关弹窗，确认框叠在上面。
        onClick: () => {
          if (!blockKeywordsOf().length) return false;
          confirmDialog({
            title: '清空屏蔽词',
            text: '会删除全部关键词，确定吗？',
            okLabel: '清空',
            danger: true,
          }).then((ok) => {
            if (!ok) return;
            write([]);
            showToast('已清空屏蔽词');
          });
          return false;
        },
      },
      { label: '完成', kind: 'primary' },
    ],
    onClose: () => onChange?.(blockKeywordsOf()),
  });
  clearButton = [...panel.querySelectorAll('.modal-actions .btn')].find((button) => button.textContent.trim() === '一键清空') || null;
  paint();
  input.focus();
}
