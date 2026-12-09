// 本机设备标识：观看记录与统计按设备分开计，局域网广播也用这个名字。
const ID_KEY = 'simple-live.device.id.v1';
const NAME_KEY = 'simple-live.device.name.v1';
const NAMES_KEY = 'simple-live.devices.v1';

let cachedId = '';

function randomId() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `dev-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/// 本机设备 id：首次调用时生成并落盘，之后不再变。
export function localDeviceId() {
  if (cachedId) return cachedId;
  let id = '';
  try {
    id = localStorage.getItem(ID_KEY) || '';
  } catch {
    id = '';
  }
  if (!id) {
    id = randomId();
    try {
      localStorage.setItem(ID_KEY, id);
    } catch {
      /* 存储不可用时只在本次会话里用 */
    }
  }
  cachedId = id;
  return id;
}

/// 本机设备名。空串表示还没命名，界面要提示填一次。
export function localDeviceName() {
  try {
    return String(localStorage.getItem(NAME_KEY) || '').trim();
  } catch {
    return '';
  }
}

/// 设备名上限 24 字，超出的截掉；空名等于清除。
export const DEVICE_NAME_LIMIT = 24;

export function setLocalDeviceName(name) {
  const text = String(name || '').trim().slice(0, DEVICE_NAME_LIMIT);
  try {
    if (text) localStorage.setItem(NAME_KEY, text);
    else localStorage.removeItem(NAME_KEY);
  } catch {
    /* 同上 */
  }
  const map = loadDeviceNames();
  if (text) map[localDeviceId()] = text;
  else delete map[localDeviceId()];
  saveDeviceNames(map);
  return text;
}

/// 已知设备表（id → 名字）：本机的与同步包带来的都在这里。
export function loadDeviceNames() {
  try {
    const map = JSON.parse(localStorage.getItem(NAMES_KEY) || '{}');
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch {
    return {};
  }
}

function saveDeviceNames(map) {
  try {
    localStorage.setItem(NAMES_KEY, JSON.stringify(map));
  } catch {
    /* 空间不足时放弃，不影响主流程 */
  }
}

/// 合并对端的设备表：同名键以本机为准，缺的补进来。
export function mergeDeviceNames(incoming) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return 0;
  const map = loadDeviceNames();
  let added = 0;
  for (const [id, name] of Object.entries(incoming)) {
    const key = String(id || '').trim();
    const text = String(name || '').trim().slice(0, DEVICE_NAME_LIMIT);
    if (!key || !text || map[key]) continue;
    map[key] = text;
    added += 1;
  }
  if (added) saveDeviceNames(map);
  return added;
}

/// 设备显示名：没登记过的给一个带短码的兜底名，避免两台都叫「未知设备」。
export function deviceLabel(id) {
  const key = String(id || '');
  if (!key) return '本机';
  if (key === localDeviceId()) return localDeviceName() || '本机';
  const names = loadDeviceNames();
  if (names[key]) return names[key];
  return `设备 ${key.slice(-4)}`;
}
