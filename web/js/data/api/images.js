// 图片地址规范化与数字格式。
export function canonicalImage(url) {
  if (!url) return '';
  let value = String(url).trim();
  if (value.startsWith('//')) value = `https:${value}`;
  if (value.startsWith('http://') && /(hdslb|biliimg|douyu|douyucdn|huya|msstatic|douyinpic|kuaishou)/i.test(value)) {
    value = `https://${value.slice(7)}`;
  }
  return value;
}

/// 让 CDN 返回缩略图，减少解码与显存开销。
export function coverImage(url, platform) {
  const value = canonicalImage(url);
  if (!value || platform !== 'bilibili' || !/hdslb\.com/i.test(value)) return value;
  const [base, query] = value.split('?');
  if (base.includes('@')) return value;
  return `${base}@480w_270h_1c.webp${query ? `?${query}` : ''}`;
}

/// 主播头像：B 站的 face 图动辄几百 KB，列表里只要几十像素，让 CDN 直接缩。
export function avatarImage(url, size = 22) {
  const value = canonicalImage(url);
  if (!value || !/hdslb\.com/i.test(value)) return value;
  const [base, query] = value.split('?');
  if (base.includes('@')) return value;
  const px = Math.max(48, Math.round(size * 3));
  return `${base}@${px}w_${px}h_1c.webp${query ? `?${query}` : ''}`;
}

export function categoryImage(url) {
  const value = canonicalImage(url);
  if (!value || !/hdslb\.com/i.test(value)) return value;
  const [base, query] = value.split('?');
  if (base.includes('@')) return value;
  return `${base}@96w_96h_1c.webp${query ? `?${query}` : ''}`;
}

export function formatOnline(value) {
  const number = Number(value) || 0;
  if (number >= 10000) {
    return `${(number / 10000).toFixed(1)}万`;
  }
  return String(number);
}

export function formatCount(value) {
  const number = Number(value) || 0;
  if (number >= 100000000) return `${(number / 100000000).toFixed(1)}亿`;
  if (number >= 10000) return `${(number / 10000).toFixed(1)}万`;
  return String(number);
}
