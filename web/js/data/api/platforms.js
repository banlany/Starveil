// 平台清单与房间地址。
// 已接入的平台列表。
export const ALL_PLATFORMS = ['bilibili', 'douyu', 'huya', 'douyin', 'kuaishou'];
// 当前环境启用的平台；全部接入后与 ALL_PLATFORMS 一致。
export const ENABLED_PLATFORMS = ALL_PLATFORMS;

/// 后端枚举会序列化成 "Bilibili" 这种 PascalCase，统一收敛成小写 id。
export function normalizePlatform(value) {
  const text = String(value ?? '').toLowerCase();
  if (text.startsWith('bilibili')) return 'bilibili';
  if (text.startsWith('douyu')) return 'douyu';
  if (text.startsWith('huya')) return 'huya';
  if (text.startsWith('douyin')) return 'douyin';
  if (text.startsWith('kuaishou')) return 'kuaishou';
  return text;
}

export function isPlatformEnabled(platform) {
  return ENABLED_PLATFORMS.includes(platform);
}

/// 直播间在平台站内的地址，用于「在浏览器打开」。
export function roomUrl(platform, roomId) {
  switch (platform) {
    case 'bilibili':
      return `https://live.bilibili.com/${roomId}`;
    case 'douyu':
      return `https://www.douyu.com/${roomId}`;
    case 'huya':
      return `https://www.huya.com/${roomId}`;
    case 'douyin':
      return `https://live.douyin.com/${roomId}`;
    case 'kuaishou':
      return `https://live.kuaishou.com/u/${roomId}`;
    default:
      return '';
  }
}
