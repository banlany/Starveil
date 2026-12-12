// 各设置分区的行配置：每个分区返回一组 { label, rows }，由 rows.js 画成实际控件。
import { appearanceSection } from './sections/appearance.js';
import { homeSection } from './sections/home.js';
import { playbackSection } from './sections/playback.js';
import { danmakuSection } from './sections/danmaku.js';
import { followSection } from './sections/follow.js';
import { otherSection } from './sections/other.js';

const SECTIONS = {
  appearance: appearanceSection,
  home: homeSection,
  playback: playbackSection,
  danmaku: danmakuSection,
  follow: followSection,
  other: otherSection,
};

export function detailSections(key, ctx, repaint) {
  const section = SECTIONS[key];
  if (section) return section(ctx, repaint);
  return [{ label: '设置', rows: [{ type: 'info', title: '这个页面还在整理中', value: '' }] }];
}
