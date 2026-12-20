// 登录态巡检：Cookie 有效期、平台在线校验与提醒。
// 账号管理页、启动流程与进入直播间共用，同一平台的并发校验会合并成一次请求。
import { api } from '../data/api/index.js';
import { ACCOUNT_PLATFORMS, loadLogin, loginHealth, updateLogin } from '../data/store/index.js';
import { showToast } from '../ui/components/index.js';
import { PLATFORM_META } from '../ui/icons.js';

/// 有在线校验接口的平台；其余只按 Cookie 关键字段与本地记录的过期时间判断。
export const ONLINE_CHECK_PLATFORMS = new Set(['bilibili', 'douyu']);

/// 同一登录态两次在线校验的最小间隔；进房、打开账号页与后台巡检都受它约束。
const RECHECK_MS = 5 * 60 * 1000;
/// 同一平台同类提醒的最短间隔，避免连续进入多个直播间时反复弹提示。
const NOTIFY_COOLDOWN_MS = 30 * 60 * 1000;
/// 进房提醒单独计冷却，比全局提示短，但连续切换同平台房间不会反复弹。
const ROOM_NOTIFY_COOLDOWN_MS = 10 * 60 * 1000;
/// 启动后的定时巡检周期。
const WATCH_INTERVAL_MS = 6 * 60 * 60 * 1000;
/// 应用回到前台时的巡检最小间隔。
const RESUME_CHECK_MS = 30 * 60 * 1000;

const inFlight = new Map();
const notifiedAt = new Map();
let lastFullCheck = 0;

function labelOf(platform) {
  return PLATFORM_META[platform]?.short || platform;
}

async function verifyOnline(platform, cookie) {
  const user = await api.loginStatus(platform, cookie);
  if (!user || typeof user.logged_in !== 'boolean') {
    throw new Error('登录状态接口返回异常');
  }
  return user;
}

/// 把在线校验结果写回登录记录。校验期间 Cookie 被替换时丢弃旧结果。
function applyOnlineResult(platform, cookie, user) {
  const current = loadLogin(platform);
  if (!current?.cookie || current.cookie !== cookie) return null;
  const patch = { checkedAt: Date.now() };
  if (user.logged_in) {
    patch.invalid = false;
    patch.invalidMessage = '';
    if (user.name) patch.name = user.name;
    if (user.avatar) patch.avatar = user.avatar;
    if (user.uid) patch.uid = user.uid;
    // 平台确认有效但本地记录的过期时间已过：清掉过期时间，避免持续误报。
    if (Number(current.expiresAt) && Number(current.expiresAt) <= Date.now()) patch.expiresAt = 0;
  } else {
    patch.invalid = true;
    patch.invalidMessage = user.message || 'Cookie 无效或已过期';
  }
  const next = updateLogin(platform, patch);
  return next;
}

function notifyKey(channel, platform, state) {
  return `${channel}:${platform}:${state}`;
}

function notifyHealth(platform, health, channel = 'general') {
  if (health.state !== 'expired' && health.state !== 'expiring') return;
  const key = notifyKey(channel, platform, health.state);
  const now = Date.now();
  const cooldown = channel === 'room' ? ROOM_NOTIFY_COOLDOWN_MS : NOTIFY_COOLDOWN_MS;
  if (now - (notifiedAt.get(key) || 0) < cooldown) return;
  notifiedAt.set(key, now);
  const label = labelOf(platform);
  if (health.state === 'expired') {
    const prefix =
      channel === 'room' ? `${label}登录已过期，当前画质可能受限` : `${label}登录已过期`;
    showToast(`${prefix}，请到「我的 → 账号管理」重新登录`, 'error', 6000);
  } else {
    showToast(`${label}登录将在 ${health.daysLeft} 天后过期，建议重新登录`, 'info', 6000);
  }
}

/// 某平台重新登录或退出后清掉提醒冷却，下一次异常会立即提示。
export function resetAccountNotice(platform) {
  for (const key of [...notifiedAt.keys()]) {
    if (key.includes(`:${platform}:`)) notifiedAt.delete(key);
  }
}

/// 巡检单个平台：按需做在线校验，返回最新状态；`notify` 为真时对异常状态提示一次。
export function checkAccount(platform, { notify = false, channel = 'general', force = false } = {}) {
  const existing = inFlight.get(platform);
  if (existing) {
    if (!notify) return existing;
    return existing.then((result) => {
      if (result.login) notifyHealth(platform, loginHealth(loadLogin(platform) || result.login), channel);
      return result;
    });
  }
  const run = (async () => {
    const login = loadLogin(platform);
    if (!login?.cookie) {
      return { state: 'none', health: { state: 'none' }, login: null };
    }
    const cookie = login.cookie;
    let current = login;
    let health = loginHealth(current);
    const online = ONLINE_CHECK_PLATFORMS.has(platform);
    const now = Date.now();
    const stale = !current.checkedAt || now - Number(current.checkedAt) >= RECHECK_MS;
    const expiredByTime = health.state === 'expired' && health.reason !== 'invalid';
    if (online && (force || (stale && !expiredByTime))) {
      try {
        const user = await verifyOnline(platform, cookie);
        const updated = applyOnlineResult(platform, cookie, user);
        if (updated) {
          current = updated;
          health = loginHealth(current);
        }
      } catch (error) {
        // 网络或接口异常不代表登录失效，保留上一次的状态。
        console.warn('在线校验登录态失败', platform, error);
      }
    }
    if (notify) notifyHealth(platform, health, channel);
    return { state: health.state, health, login: current };
  })();
  const tracked = run.finally(() => {
    if (inFlight.get(platform) === tracked) inFlight.delete(platform);
  });
  inFlight.set(platform, tracked);
  return tracked;
}

/// 巡检全部已保存的平台；最多三个在线请求，可并行。
export async function checkAllAccounts({ notify = false, force = false } = {}) {
  const platforms = ACCOUNT_PLATFORMS.filter((platform) => loadLogin(platform)?.cookie);
  lastFullCheck = Date.now();
  await Promise.all(
    platforms.map((platform) => checkAccount(platform, { notify, force }).catch(() => null))
  );
}

/// 账号页「检测登录」按钮：在线校验并给出明确结果；不支持在线校验的平台只查本地信息。
export async function testAccount(platform) {
  const login = loadLogin(platform);
  if (!login?.cookie) return null;
  const label = labelOf(platform);
  if (!ONLINE_CHECK_PLATFORMS.has(platform)) {
    const health = loginHealth(login);
    if (health.state === 'expired') {
      showToast(`${label}登录已过期，请重新登录`, 'error', 5000);
      return false;
    }
    if (health.state === 'expiring') {
      showToast(`${label}登录将在 ${health.daysLeft} 天后过期`, 'info', 5000);
      return true;
    }
    showToast(`${label}已保存登录凭据（该平台暂不支持在线校验）`, 'info', 4000);
    return true;
  }
  const cookie = login.cookie;
  let user;
  try {
    user = await verifyOnline(platform, cookie);
  } catch (error) {
    showToast(`${label}登录检测失败：${error}`, 'error', 5000);
    return null;
  }
  const updated = applyOnlineResult(platform, cookie, user);
  if (!updated) return null;
  const health = loginHealth(updated);
  if (health.state === 'expired') {
    // 手动检测已明确告知过期，记下冷却避免启动或进房立刻重复提示。
    notifiedAt.set(notifyKey('general', platform, 'expired'), Date.now());
    notifiedAt.set(notifyKey('room', platform, 'expired'), Date.now());
    showToast(`${label}登录已失效：${user.message || 'Cookie 无效或已过期'}`, 'error', 6000);
    return false;
  }
  resetAccountNotice(platform);
  if (health.state === 'expiring') {
    showToast(`${label}登录有效，将在 ${health.daysLeft} 天后过期`, 'success', 5000);
  } else {
    showToast(`${label}登录有效`, 'success', 3000);
  }
  return true;
}

let watchStarted = false;

/// 旧版本给不支持在线校验的平台写过 invalid，启动时清掉。
function clearUnsupportedInvalid() {
  for (const platform of ACCOUNT_PLATFORMS) {
    if (ONLINE_CHECK_PLATFORMS.has(platform)) continue;
    const login = loadLogin(platform);
    if (login?.cookie && login.invalid) updateLogin(platform, { invalid: false, invalidMessage: '' });
  }
}

/// 启动后台巡检：延后首轮避开启动高峰，此后定时巡检并在回到前台时补检。
export function startAccountWatch() {
  if (watchStarted) return;
  watchStarted = true;
  clearUnsupportedInvalid();
  const hasLogins = () => ACCOUNT_PLATFORMS.some((platform) => loadLogin(platform)?.cookie);
  setTimeout(() => {
    if (hasLogins()) checkAllAccounts({ notify: true }).catch(() => {});
  }, 2600);
  setInterval(() => {
    if (hasLogins()) checkAllAccounts({ notify: true }).catch(() => {});
  }, WATCH_INTERVAL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !hasLogins()) return;
    if (Date.now() - lastFullCheck < RESUME_CHECK_MS) return;
    checkAllAccounts({ notify: true }).catch(() => {});
  });
}
