// 旧版 `simple-live.` 存储键在启动时一次性搬到 `starveil.`，旧的已删。
const LEGACY_PREFIX = 'simple-live.';
const PREFIX = 'starveil.';

export function migrateLegacyStorage() {
  try {
    const keys = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(LEGACY_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      const next = PREFIX + key.slice(LEGACY_PREFIX.length);
      const value = localStorage.getItem(key);
      if (value !== null && localStorage.getItem(next) === null) localStorage.setItem(next, value);
      localStorage.removeItem(key);
    }
  } catch {
    /* 存储不可用时跳过，下次启动再迁 */
  }
}
