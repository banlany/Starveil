// 同步包编解码入口：新包一律 v3，读取时按版本分流到各自模块，便于后续移除 v2。
import { decodeV2, isV2Bundle } from './v2.js';
import { decodeV3, encodeV3 } from './v3.js';

export { BUNDLE_VERSION } from './version.js';

/// 规范结构 → v3 精简 JSON 文本（传输层再对文本做 gzip）。
export function encodeBundle(bundle) {
  return JSON.stringify(encodeV3(bundle));
}

/// 任意同步包对象 → 规范结构；已解码的规范结构原样返回。
export function decodeBundle(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('无法识别的文件格式');
  }
  if (Number(data.v) === 3) return decodeV3(data);
  const wireVersion = Number(data.v);
  if (Number.isFinite(wireVersion) && wireVersion > 3) {
    throw new Error(`同步包版本 ${wireVersion} 高于本机支持的 3，请先升级应用`);
  }
  // decodeV3 的产物：version 为 3 且没有 v 标记。
  if (data.v === undefined && Number(data.version) === 3) return data;
  if (isV2Bundle(data)) return decodeV2(data);
  const version = Number(data.version) || 1;
  if (version > 2) {
    throw new Error(`同步包版本 ${version} 高于本机支持的 2，请先升级应用`);
  }
  throw new Error('无法识别的同步包格式');
}
