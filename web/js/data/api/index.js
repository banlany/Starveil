// Tauri 命令封装。浏览器里直接打开 web/ 时退化为演示数据，方便单独调样式。
import { historyApi } from './history.js';
import { roomApi } from './rooms.js';
import { statsApi } from './stats.js';
import { reportApi } from './report.js';
import { systemApi } from './system.js';

export {
  ALL_PLATFORMS,
  normalizePlatform,
  roomUrl,
} from './platforms.js';
export {
  avatarImage,
  canonicalImage,
  categoryImage,
  coverImage,
  formatCount,
  formatOnline,
} from './images.js';
export { listFonts } from './bridge.js';

export const api = { ...roomApi, ...systemApi, ...statsApi, ...historyApi, ...reportApi };
