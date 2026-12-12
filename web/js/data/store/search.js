// 搜索历史：最近 12 条关键词，落盘与导入合并都在这里。
import { state } from './state.js';

const SEARCH_KEY = 'simple-live.search.v2';

function loadSearch() {
  try {
    const list = JSON.parse(localStorage.getItem(SEARCH_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function addSearchHistory(keyword) {
  const value = keyword.trim();
  if (!value) return;
  const list = [value, ...state.search.recent.filter((item) => item !== value)].slice(0, 12);
  state.search.recent = list;
  localStorage.setItem(SEARCH_KEY, JSON.stringify(list));
}

export function clearSearchHistory() {
  state.search.recent = [];
  localStorage.removeItem(SEARCH_KEY);
}

/// 导出/同步要用到的完整搜索历史（`state.search.recent` 与落盘同源，这里只是给调用方一份拷贝）。
export function loadSearchHistory() {
  return loadSearch();
}

/// 导入时合并搜索历史：本机顺序保留，对端独有的关键词追加在后面，仍按 12 条截断。
/// `replace` 为 true 时丢掉本机那份，只留对端的关键词。
export function mergeSearchHistory(list, options = {}) {
  const current = options.replace === true ? [] : loadSearch().slice();
  const seen = new Set(current);
  let added = 0;
  for (const item of Array.isArray(list) ? list : []) {
    const keyword = String(item ?? '').trim();
    if (!keyword || seen.has(keyword)) continue;
    seen.add(keyword);
    current.push(keyword);
    added += 1;
  }
  const cleaned = current.slice(0, 12);
  state.search.recent = cleaned;
  if (cleaned.length) localStorage.setItem(SEARCH_KEY, JSON.stringify(cleaned));
  else localStorage.removeItem(SEARCH_KEY);
  return added;
}
