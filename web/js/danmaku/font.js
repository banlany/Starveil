// 界面字体取自 body 计算后的 font-family。
export function themeFontFamily() {
  try {
    const value = getComputedStyle(document.body).fontFamily;
    if (value && value.trim()) return value;
  } catch {
    /* 取不到就用兜底 */
  }
  return '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", sans-serif';
}
