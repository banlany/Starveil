// 字体选择浮层：窗口立即出现，字体清单在后台读取，读完后分批渲染。
// 设置页的界面字体、弹幕字体，以及直播间弹幕面板共用；字体清单来自后端 `list_fonts`。
import { listFonts } from '../data/api/index.js';
import { icon } from './icons.js';

/// 每次渲染的条目数。系统字体可上千条，一次性建完会卡住首帧。
const BATCH = 60;
/// 距列表底部多少像素时继续加载下一批。
const LOAD_AHEAD = 200;

/// 字体名 → 显示名；清单里没有时原样返回，空值给 `fallback`。
export async function fontLabelOf(name, fallback = '跟随默认') {
  const key = String(name || '').trim();
  if (!key) return fallback;
  const fonts = await listFonts();
  return fonts.find((font) => font.name === key)?.label || key;
}

/// 打开字体选择浮层。`current` 为空串表示「跟随」，显示为 `followLabel`。
export function openFontPicker({ current = '', followLabel = '跟随默认', onPick } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'font-picker-overlay';
  overlay.innerHTML = `
    <div class="font-picker" role="dialog" aria-label="选择字体">
      <div class="font-picker-head">
        <span>选择字体</span>
        <button class="icon-btn font-picker-close" title="关闭">${icon('close', 16)}</button>
      </div>
      <label class="font-picker-search">
        ${icon('search', 15)}
        <input class="font-picker-input" type="search" placeholder="搜索字体名" spellcheck="false" autocomplete="off" />
      </label>
      <div class="font-picker-list" role="listbox"></div>
      <p class="font-picker-note">只列出系统已安装的字体；选中后缺字的部分回落到界面字体。</p>
    </div>`;

  const list = overlay.querySelector('.font-picker-list');
  const input = overlay.querySelector('.font-picker-input');
  let fonts = [];
  let loaded = false;
  let closed = false;
  let rows = [];
  let shown = 0;
  let tail = null;

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
  };

  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  };

  /// 跟随项在前，其后是按关键字过滤的字体。
  const collect = () => {
    const query = input.value.trim().toLowerCase();
    const result = [];
    if (!query || followLabel.toLowerCase().includes(query)) result.push({ name: '', label: followLabel });
    for (const font of fonts) {
      if (query && !font.label.toLowerCase().includes(query) && !font.name.toLowerCase().includes(query)) continue;
      result.push(font);
    }
    return result;
  };

  const itemOf = (row) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `font-picker-item${row.name === current ? ' active' : ''}`;
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', String(row.name === current));
    // 字体名走样式而不是 HTML，避免名字里的引号破坏标记。
    if (row.name) button.style.fontFamily = `"${row.name}"`;
    const label = document.createElement('span');
    label.className = 'font-picker-name';
    label.textContent = row.label;
    const sample = document.createElement('span');
    sample.className = 'font-picker-sample';
    sample.textContent = row.name ? 'Aa 直播' : '';
    button.append(label, sample);
    if (row.name === current) button.insertAdjacentHTML('beforeend', icon('check', 16));
    button.addEventListener('click', () => {
      close();
      onPick?.(row.name);
    });
    return button;
  };

  /// 列表底部的「还有 N 个」，滚动到这里就继续加载。
  const updateTail = () => {
    tail?.remove();
    tail = null;
    if (shown >= rows.length) return;
    tail = document.createElement('div');
    tail.className = 'font-picker-more';
    tail.textContent = `继续滚动查看更多（还剩 ${rows.length - shown} 个）`;
    list.appendChild(tail);
  };

  const appendBatch = () => {
    const end = Math.min(rows.length, shown + BATCH);
    const frag = document.createDocumentFragment();
    for (; shown < end; shown += 1) frag.appendChild(itemOf(rows[shown]));
    tail?.remove();
    tail = null;
    list.appendChild(frag);
    updateTail();
  };

  /// 一批填不满视口时（窗口高、条目少）继续补，否则滚不动就看不到剩下的。
  const fillViewport = () => {
    if (closed || shown >= rows.length) return;
    if (list.scrollHeight - list.clientHeight < LOAD_AHEAD / 4) {
      appendBatch();
      requestAnimationFrame(fillViewport);
    }
  };

  const paintLoading = () => {
    rows = [];
    shown = 0;
    tail = null;
    list.replaceChildren();
    const box = document.createElement('div');
    box.className = 'font-picker-loading';
    box.innerHTML = `<span class="spinner"></span><span>正在读取系统字体…</span>`;
    list.appendChild(box);
  };

  const paintEmpty = (text) => {
    rows = [];
    shown = 0;
    tail = null;
    list.replaceChildren();
    const box = document.createElement('div');
    box.className = 'font-picker-empty';
    box.textContent = text;
    list.appendChild(box);
  };

  // 建立列表：筛选结果从头开始，一次渲染一批。
  const paint = () => {
    if (!loaded) {
      paintLoading();
      return;
    }
    rows = collect();
    shown = 0;
    tail = null;
    if (!rows.length) {
      paintEmpty(fonts.length ? '没有匹配的字体' : '这个平台读不到系统字体清单');
      return;
    }
    list.replaceChildren();
    appendBatch();
    requestAnimationFrame(fillViewport);
  };

  list.addEventListener('scroll', () => {
    if (shown >= rows.length) return;
    if (list.scrollTop + list.clientHeight < list.scrollHeight - LOAD_AHEAD) return;
    appendBatch();
  });

  overlay.querySelector('.font-picker-close').addEventListener('click', close);
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) close();
  });
  input.addEventListener('input', paint);
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    list.querySelector('.font-picker-item')?.click();
  });
  document.addEventListener('keydown', onKey, true);

  document.body.appendChild(overlay);
  paintLoading();
  input.focus();

  listFonts().then((result) => {
    if (closed) return;
    fonts = result;
    loaded = true;
    paint();
  });

  return close;
}
