// 设置分区：other
import { cachedPageCount, dropAllPages, pageKeepMs, pagePathLabel, sweepPages } from '../../../app/pager.js';
import { getSetting, showToast } from '../shared.js';

export function otherSection(ctx, repaint) {
  const ttl = Math.round(pageKeepMs() / 60000);
  const kept = cachedPageCount();
  const low = getSetting('other.memoryLevel') === 'low';
  return [
    {
      label: '内存管理',
      rows: [
        {
          type: 'radioGroup',
          key: 'other.memoryLevel',
          title: '当前模式',
          options: [
            { label: '默认', value: 'normal', desc: `进入子页面时母页面留着，回到该页直接用缓存；离开超过 ${ttl} 分钟整页释放` },
            { label: '低内存', value: 'low', desc: '离开即释放，回来重新加载；长时间开着更省内存' },
          ],
          // 切到低内存档时，已经留在缓存里的页面也用不上了，一起释放。
          onChange: () => (getSetting('other.memoryLevel') === 'low' ? dropAllPages() : sweepPages()),
        },
      ],
    },
    {
      label: '页面缓存',
      rows: [
        {
          type: 'info',
          title: '当前路径',
          desc: '一级页在左，当前页在右',
          value: pagePathLabel() || '首页',
        },
        {
          type: 'info',
          title: '保留中的页面',
          desc: low
            ? '低内存档不保留页面，离开的页面当场释放；直播间离开即断开播放与弹幕连接'
            : `离开超过 ${ttl} 分钟未回到的页面整页释放，回来重新加载；直播间离开即断开播放与弹幕连接`,
          value: kept ? `${kept} 个` : '无',
        },
        {
          type: 'action',
          kind: 'run',
          title: '立即释放',
          desc: '清掉保留中的全部页面，再进入时重新加载',
          onClick: (_, repaint) => {
            dropAllPages();
            repaint();
            showToast('已释放保留的页面');
          },
        },
      ],
    },
  ];
}
