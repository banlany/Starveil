// 按钮：功能按钮只有 primary / ghost 两种底色，small 是小号，danger 是危险动作，
// nav 用于导航型按钮（去描边）。所有按钮统一从这里出，调用方不再手写 class。

import { icon } from '../icons.js';
import { escapeHtml } from './text.js';

/// `attrs` 放额外属性（data-*、aria-*、条件 disabled 等），内容按纯文本转义。
export function buttonHtml({
  label = '',
  variant = '',
  small = false,
  danger = false,
  nav = false,
  icon: iconName = '',
  iconSize = 0,
  id = '',
  className = '',
  attrs = '',
  disabled = false,
} = {}) {
  const classes = ['btn', variant, small ? 'small' : '', danger ? 'danger' : '', nav ? 'nav' : '', className]
    .filter(Boolean)
    .join(' ');
  const mark = iconName ? icon(iconName, iconSize || (small ? 14 : 16)) : '';
  const extra = [id ? `id="${id}"` : '', disabled ? 'disabled' : '', attrs].filter(Boolean).join(' ');
  const text = label ? `${mark ? ' ' : ''}${escapeHtml(label)}` : '';
  return `<button class="${classes}"${extra ? ` ${extra}` : ''}>${mark}${text}</button>`;
}
