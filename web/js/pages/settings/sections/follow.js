// 设置分区：follow


export function followSection(ctx, repaint) {
  return [
    {
      label: '关注状态',
      rows: [
        {
          type: 'switch',
          key: 'follow.autoRefresh',
          title: '进入页面自动刷新',
          desc: '打开后每次进入关注页都刷新一次直播状态（并发数见下方）；默认关闭，避免一进页面就打几十个请求。',
        },
        {
          type: 'switch',
          key: 'follow.refreshOnLaunch',
          title: '启动应用自动刷新',
          desc: '每次启动应用后刷新一遍全部关注主播的直播状态；关注多时启动初期会有较多请求。',
        },
        { type: 'info', title: '手动刷新', desc: '点击左上角的刷新按钮，随时刷新全部关注主播的直播状态。', value: '左上角 ↻' },
        { type: 'select', key: 'follow.threads', title: '更新线程数', numeric: true, valueMap: { 0: '自动', 1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8' } },
        { type: 'select', key: 'follow.pageSize', title: '关注每页数量', numeric: true, valueMap: { 50: '50', 100: '100', 150: '150', 200: '200', 300: '300', 400: '400' } },
      ],
    },
    {
      label: '排序',
      rows: [
        // 排序按本机的进房次数与观看时长合成，直播中的始终排在前面。
        { type: 'select', key: 'follow.sortWindow', title: '按观看排序', numeric: true, valueMap: { 7: '近 7 天', 15: '近 15 天', 0: '全部记录' }, desc: '指数由本机的进房次数与观看时长合成，10 分钟观看折算一次进房；直播中的主播始终排在前面。' },
      ],
    },
  ];
}
