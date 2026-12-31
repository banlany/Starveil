// 关注卡片菜单：右键、长按与键盘菜单键，与主播卡片共用弹出与手势逻辑。
import { bindMenuTrigger } from '../../ui/components/card-menu.js';
import { openFollowTagPicker } from './tag-manager.js';

/// `onOpen` 打开直播间，`onStar` 切换特别关注，`onRemove` 走取消关注确认，`onReload` 刷新列表。
export function bindFollowCardMenu(card, item, { onOpen, onStar, onRemove, onReload } = {}) {
  bindMenuTrigger(card, () => {
    const starred = Boolean(item.starred);
    return [
      { label: '打开直播间', icon: 'play', onClick: () => onOpen?.() },
      { separator: true },
      { label: '特别关注', icon: starred ? 'starFilled' : 'star', active: starred, onClick: () => onStar?.(!starred) },
      { label: '设置标签', icon: 'tag', onClick: () => openFollowTagPicker(item, { reload: onReload }) },
      { separator: true },
      { label: '取消关注', icon: 'userMinus', onClick: () => onRemove?.() },
    ];
  });
}
