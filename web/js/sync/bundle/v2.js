// 旧版 v2 同步包解码：只负责识别与字段收敛，v2 停止支持时连同本文件一起移除。
const BUNDLE_FIELDS = [
  'settings',
  'follow',
  'categoryFavorites',
  'blocked',
  'history',
  'search',
  'stats',
  'accounts',
  'devices',
];

/// v2 及更早的明文同步包：没有 v 标记且 version <= 2，带任一已知段。
export function isV2Bundle(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (data.v !== undefined && Number(data.v) !== 2) return false;
  const version = Number(data.version) || 1;
  if (version > 2) return false;
  if (Array.isArray(data.follows)) return false;
  return BUNDLE_FIELDS.some((key) => data[key] !== undefined && data[key] !== null);
}

export function decodeV2(data) {
  const version = Number(data.version) || 1;
  if (version > 2) throw new Error(`同步包版本 ${version} 高于本机支持的 2，请先升级应用`);
  const out = { version: 2, exportedAt: String(data.exportedAt || data.exported_at || '') };
  for (const key of BUNDLE_FIELDS) {
    if (data[key] !== undefined && data[key] !== null) out[key] = data[key];
  }
  return out;
}
