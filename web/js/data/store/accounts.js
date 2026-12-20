// 平台登录信息：按平台存 Cookie，导出备份时一起带走。
const LOGIN_PREFIX = 'simple-live.login.v1.';

export function loadLogin(platform) {
  try {
    return JSON.parse(localStorage.getItem(LOGIN_PREFIX + platform) || 'null');
  } catch {
    return null;
  }
}

export function saveLogin(platform, data) {
  localStorage.setItem(LOGIN_PREFIX + platform, JSON.stringify(data));
}

/// 参与备份/同步的登录平台，须与设置页支持的登录平台一致。
export const ACCOUNT_PLATFORMS = ['bilibili', 'douyu', 'douyin', 'kuaishou', 'huya'];

/// 收集本机已登录的平台，供“导出备份”使用。
export function collectAccounts() {
  const accounts = {};
  for (const platform of ACCOUNT_PLATFORMS) {
    const login = loadLogin(platform);
    if (login?.cookie) accounts[platform] = login;
  }
  return accounts;
}

export function clearLogin(platform) {
  localStorage.removeItem(LOGIN_PREFIX + platform);
}
