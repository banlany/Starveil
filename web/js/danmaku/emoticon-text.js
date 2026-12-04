// 关闭弹幕表情时，平台图片表情按带中括号的表情代码显示。

/// Unicode emoji 不是平台图片表情包，保持原样。
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\uFE0F\u200D\u{1F3FB}-\u{1F3FF}\s]+$/u;

/// 正文里不带中括号的图片表情名补上方括号；已有占位符与 Unicode emoji 不变。
export function plainEmoticonText(message) {
  const text = message.text == null ? '' : String(message.text);
  const list = Array.isArray(message.emoticons) ? message.emoticons : [];
  if (!text || !list.length) return text;
  let out = text;
  const seen = new Set();
  for (const item of list) {
    const key = typeof item?.key === 'string' ? item.key.trim() : '';
    if (!key || seen.has(key) || key.startsWith('[') || EMOJI_ONLY.test(key)) continue;
    seen.add(key);
    // 正文里已经是 [key] 占位时不能再包一层，否则显示成 [[key]]。
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`(?<!\\[)${escaped}(?!\\])`, 'g'), `[${key}]`);
  }
  return out;
}
