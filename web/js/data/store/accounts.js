// 平台登录信息：按平台存 Cookie，导出备份时一起带走。
const LOGIN_PREFIX = 'simple-live.login.v1.';

/// 距过期不足这个时长时提醒；剩余天数按 24 小时向上取整。
export const LOGIN_EXPIRY_WARN_MS = 3 * 24 * 60 * 60 * 1000;
const LOGIN_DAY_MS = 24 * 60 * 60 * 1000;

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

/// 只更新已有登录记录里的字段，不覆盖 Cookie。
export function updateLogin(platform, patch) {
  const current = loadLogin(platform);
  if (!current?.cookie) return null;
  const next = { ...current, ...patch };
  saveLogin(platform, next);
  return next;
}

/// 登录状态：
/// - `none` 未保存登录
/// - `expired` 在线校验判定失效（invalid）或已知有效期已过
/// - `expiring` 已知有效期在提醒窗口内
/// - `ok` 已知有效或暂无过期信息（未做在线校验）
export function loginHealth(login, now = Date.now()) {
  if (!login?.cookie) return { state: 'none' };
  if (login.invalid === true) return { state: 'expired', expiresAt: 0, reason: 'invalid' };
  const expiresAt = Number(login.expiresAt) || 0;
  if (!expiresAt) return { state: 'ok', expiresAt: 0 };
  if (expiresAt <= now) return { state: 'expired', expiresAt };
  if (expiresAt - now <= LOGIN_EXPIRY_WARN_MS) {
    return {
      state: 'expiring',
      expiresAt,
      daysLeft: Math.max(1, Math.ceil((expiresAt - now) / LOGIN_DAY_MS)),
    };
  }
  return { state: 'ok', expiresAt };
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
