// 后端调用：Tauri 命令、斗鱼签名与系统字体清单。
import { douyinMsToken, signDouyinQuery } from '../douyin-sign-bridge.js';
import { demo } from './demo.js';

const TAURI = window.__TAURI__;
const hasTauri = Boolean(TAURI?.core?.invoke);
const invoke = hasTauri ? TAURI.core.invoke : null;

// 斗鱼签名：脚本由后端按房间拉取，在 WebView 内用当前时间戳重新签名。
const douyuSessions = new Map();
const DOUYU_SESSION_LIMIT = 16;

function signDouyu(script, roomId, did) {
  if (!window.CryptoJS?.MD5) throw new Error('CryptoJS 未加载，无法计算斗鱼签名');
  const factory = new Function(`${script}\n;return ub98484234;`);
  const signer = factory();
  if (typeof signer !== 'function') throw new Error('斗鱼签名脚本没有返回函数');
  const signed = signer(String(roomId), String(did), String(Math.floor(Date.now() / 1000)));
  if (typeof signed !== 'string' || !signed.includes('sign=')) throw new Error('斗鱼签名结果为空');
  return signed;
}

/// 记住进房返回的签名脚本，返回用当前时间戳重签后的参数。
export function rememberDouyuSession(payload) {
  douyuSessions.delete(payload.key);
  douyuSessions.set(payload.key, {
    script: payload.douyu_script,
    did: payload.douyu_did,
    roomId: payload.detail.room_id,
  });
  while (douyuSessions.size > DOUYU_SESSION_LIMIT) {
    douyuSessions.delete(douyuSessions.keys().next().value);
  }
  return signDouyu(payload.douyu_script, payload.detail.room_id, payload.douyu_did);
}

/// 取流时重签：会话过期要重新进房。
export function signDouyuKey(key) {
  const session = douyuSessions.get(key);
  if (!session) throw new Error('斗鱼会话已失效，请重新进房');
  return signDouyu(session.script, session.roomId, session.did);
}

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

async function call(command, args = {}) {
  if (!invoke) return demo(command, args);
  return invoke(command, args);
}

/// 虎牙的接口偶尔会直接返回 gzip 原始字节（上游未协商压缩），重试一次通常就正常。
async function callWithRetry(command, args = {}, attempts = 3, delay = 420) {
  let last;
  for (let index = 0; index < attempts; index += 1) {
    try {
      return await call(command, args);
    } catch (error) {
      last = error;
      if (index < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw last;
}

function listCall(command, args, platform) {
  return platform === 'huya' ? callWithRetry(command, args) : call(command, args);
}

// ---------------------------------------------------------------- 抖音列表签名
// 查询串由后端拼（douyin_query），前端只算 msToken 与 a_bogus 签名。
async function douyinSign({ kind, page = 1, partition = '' }) {
  // 浏览器演示模式（直接打开 web/）没有后端，签名拿不到查询串，直接跳过。
  if (!invoke) return {};
  const msToken = douyinMsToken();
  const query = await call('douyin_query', { kind, partition, page, msToken });
  const aBogus = await signDouyinQuery(query);
  return { msToken, aBogus };
}

// 系统已装字体的家族清单（`{ name, label }`）；只请求一次，非 Windows 返回空数组。
let fontListTask = null;
export function listFonts() {
  fontListTask ??= call('list_fonts')
    .then((list) => (Array.isArray(list) ? list : []))
    .catch(() => []);
  return fontListTask;
}

export { TAURI, invoke, hasTauri, call, callWithRetry, listCall, douyinSign };
