// 通用 UI：文本、按钮、头像、卡片、提示、浮层与文件导出。
// 按职责各一份，这里只做汇总，调用方仍从 ui/components/index.js 取。

export { escapeHtml, textSpanOf, formatWatchTime } from './text.js';
export { avatarHtml, bindImageFallback } from './media.js';
export { buttonHtml } from './button.js';
export { platformChipHtml, createRoomCard, createRoomGrid, createEmptyState } from './cards.js';
export { showToast, createSpinner, createLoadMore } from './feedback.js';
export { publishNotice, dismissNotice, isNoticeDismissed, mountNoticeBar, setNoticeBarVisible } from './notice.js';
export { openModal, confirmDialog, promptDialog, dismissOverlays, openMenu } from './overlay.js';
export { saveJsonFile } from './file.js';
