// 头像与图片：头像占位、加载失败回落。

import { avatarImage } from '../../data/api/index.js';
import { escapeHtml } from './text.js';

function hashHue(value) {
  let hash = 0;
  for (const char of String(value || '?')) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

export function avatarHtml(name, image, size = 22, className = '') {
  const label = escapeHtml((name || '?').trim().slice(0, 1));
  const src = avatarImage(image, size);
  if (src) {
    return `<span class="avatar ${className}" style="width:${size}px;height:${size}px;font-size:${Math.max(10, size * 0.42)}px"><img src="${escapeHtml(src)}" alt="" loading="lazy" referrerpolicy="no-referrer" /><span class="avatar-fallback">${label}</span></span>`;
  }
  return `<span class="avatar avatar-text ${className}" style="width:${size}px;height:${size}px;font-size:${Math.max(10, size * 0.42)}px;--avatar-hue:${hashHue(name)}">${label}</span>`;
}

export function bindImageFallback(root = document) {
  for (const img of root.querySelectorAll('img[data-fallback], .avatar img')) {
    if (img.dataset.bound) continue;
    img.dataset.bound = '1';
    img.addEventListener('error', () => {
      img.classList.add('is-broken');
      img.closest('.cover')?.classList.add('cover-broken');
      img.removeAttribute('src');
    }, { once: true });
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) {
      img.classList.add('is-broken');
      img.closest('.cover')?.classList.add('cover-broken');
    }
  }
}
