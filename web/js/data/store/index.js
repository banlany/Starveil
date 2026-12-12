// 本地状态与持久化：设置、外观、关注、观看记录、统计、搜索历史。
// 对外仍是一个模块，按领域拆到同目录的兄弟文件。
import { loadSkinPacks } from '../../theme/pack.js';
import { hydrate } from './state.js';
import { loadSettings, saveSettings } from './settings.js';
import { loadHistory } from './history.js';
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

// 注册本机皮肤包，loadSettings() 里校验 appearance.skin 时才能认出它们。
loadSkinPacks();
hydrate({ settings: loadSettings(), history: loadHistory(), search: loadSearchHistory() });
// 迁移结果立即落盘：旧版的 appearance.accent / accentSource 不再留在存储里。
saveSettings();
