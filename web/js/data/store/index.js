// 本地状态与持久化：设置、外观、关注、观看记录、统计、搜索历史。
// 对外仍是一个模块，按领域拆到同目录的兄弟文件。
import { migrateLegacyStorage } from '../../core/legacy-storage.js';
import { loadSkinPacks } from '../../theme/pack.js';
import { hydrate } from './state.js';
import { loadSettings, saveSettings } from './settings.js';
import { loadSearchHistory } from './search.js';

export { SKINS } from '../../theme/registry.js';

export * from './state.js';
export * from './settings.js';
export * from './theme.js';
export * from './follow.js';
export * from './history.js';
export * from './stats.js';
export * from './search.js';
export * from './accounts.js';

// 旧前缀键先搬到新前缀，后面的读取才能拿到旧版本的数据。
migrateLegacyStorage();
// 注册本机皮肤包，loadSettings() 里校验 appearance.skin 时才能认出它们。
loadSkinPacks();
hydrate({ settings: loadSettings(), search: loadSearchHistory() });
// 规范化后的设置立即落盘。
saveSettings();
