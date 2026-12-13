// 文本工具：转义与文字边界。

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/// 元素内文字的左右边界，相对元素本身。跳过图标与空白，用于让下划线与文字等长。
export function textSpanOf(el) {
  if (!el) return null;
  const base = el.getBoundingClientRect();
  if (!base.width) return null;
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = Infinity;
  let right = -Infinity;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue;
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (!box.width) continue;
    left = Math.min(left, box.left);
    right = Math.max(right, box.right);
  }
  if (!Number.isFinite(left)) return null;
  return { left: left - base.left, width: right - left };
}
