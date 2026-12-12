// 标签表：新增、重命名、合并与删除；关注项上的标签一并同步。
import { followKey, followTagsOf, loadFollow, loadFollowTags, saveFollowTags, updateFollow } from '../../data/store/index.js';

export function roomKeyOf(item) {
  return followKey(item.platform, item.room_id);
}

/// 新标签追加在表尾；空名与重名都拒绝。
export function addTag(name) {
  const text = String(name || '').trim();
  if (!text) return false;
  const tags = loadFollowTags();
  if (tags.includes(text)) return false;
  saveFollowTags([...tags, text]);
  return true;
}

/// 删除标签只从全部关注项里摘掉，关注本身保留。
export function deleteTag(name) {
  saveFollowTags(loadFollowTags().filter((tag) => tag !== name));
  for (const item of loadFollow()) {
    const tags = followTagsOf(item);
    if (!tags.includes(name)) continue;
    updateFollow(item.platform, item.room_id, { tags: tags.filter((tag) => tag !== name) });
  }
}

export function renameTag(from, to) {
  const text = String(to || '').trim();
  if (!text || text === from) return false;
  saveFollowTags([...loadFollowTags().filter((tag) => tag !== from), text]);
  for (const item of loadFollow()) {
    const tags = followTagsOf(item);
    if (!tags.includes(from)) continue;
    const next = [...new Set(tags.map((tag) => (tag === from ? text : tag)))];
    updateFollow(item.platform, item.room_id, { tags: next });
  }
  return true;
}

export function mergeTag(from, into) {
  if (!into || into === from) return;
  saveFollowTags(loadFollowTags().filter((tag) => tag !== from));
  for (const item of loadFollow()) {
    const tags = followTagsOf(item);
    if (!tags.includes(from)) continue;
    const next = [...new Set(tags.filter((tag) => tag !== from).concat(into))];
    updateFollow(item.platform, item.room_id, { tags: next });
  }
}
