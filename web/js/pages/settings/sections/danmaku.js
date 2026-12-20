// 设置分区：danmaku
import { blockKeywordsOf, openBlockKeywordsDialog } from '../../../ui/block-keywords.js';
import { DANMAKU_PRESETS, DANMAKU_SPEED_OPTIONS, FPS_MAP, IS_MOBILE, PERF_MAP, RENDERER_MAP, TEX_CACHE_MAP, getSetting, createPresetRow } from '../shared.js';

export function danmakuSection(ctx, repaint) {
  const groups = [
    {
      label: '弹幕屏蔽',
      rows: [
        { type: 'switch', key: 'danmaku.block', title: '启用弹幕屏蔽', desc: '关闭后，关键词屏蔽会暂时失效' },
        {
          type: 'action',
          title: '关键词屏蔽',
          desc: '弹幕内容包含其中任意一个词就不显示',
          value: blockKeywordsOf().length ? `${blockKeywordsOf().length} 个` : '未设置',
          onClick: (sectionCtx, repaint, valueEl) =>
            openBlockKeywordsDialog({
              onChange: (items) => {
                if (valueEl) valueEl.textContent = items.length ? `${items.length} 个` : '未设置';
              },
            }),
        },
      ],
    },
    {
      label: '弹幕显示',
      rows: [
        { type: 'switch', key: 'danmaku.enabled', title: '默认开启弹幕' },
        createPresetRow('danmaku.area', '显示区域', DANMAKU_PRESETS.area, (value) => `${value}%`, '弹幕占据播放器顶部的高度比例'),
        createPresetRow('danmaku.lines', '显示几行', DANMAKU_PRESETS.lines, (value) => `${value} 行`, '按区域优先，超出可用高度时自动收紧'),
        { type: 'switch', key: 'danmaku.emoji', title: '显示弹幕表情', desc: '关闭后按带中括号的表情代码显示；Unicode emoji 不受影响' },
        createPresetRow('danmaku.bigEmojiLines', '大表情大小', DANMAKU_PRESETS.bigEmoji, (value) => `${value} 行`, '只能单独发送的大表情占几行高；占几行就预留几条弹幕轨道，旁边的弹幕会自动让开'),
        { type: 'select', key: 'danmaku.speed', title: '滚动速度', desc: '固定像素速度，不随屏幕大小变化', numeric: false, valueMap: Object.fromEntries(DANMAKU_SPEED_OPTIONS.map(({ value, label }) => [value, label])) },
        createPresetRow('danmaku.opacity', '不透明度', DANMAKU_PRESETS.opacity, (value) => `${value}%`),
        createPresetRow('danmaku.font', '字体大小', DANMAKU_PRESETS.font, (value) => `${value} px`),
        ...(IS_MOBILE ? [] : [{ type: 'font', key: 'danmaku.fontFamily', title: '字体', desc: '作用于弹幕画布与右侧聊天列表', followLabel: '跟随界面' }]),
        { type: 'select', key: 'danmaku.weight', title: '字体粗细', numeric: true, valueMap: { 300: '极细', 400: '很细', 500: '正常', 600: '小粗', 700: '偏粗', 800: '很粗', 900: '极粗' } },
        { type: 'switch', key: 'danmaku.stroke', title: '弹幕描边' },
        createPresetRow('danmaku.strokeWidth', '描边宽度', DANMAKU_PRESETS.strokeWidth, (value) => `${value} px`),
        { type: 'select', key: 'danmaku.fps', title: '帧率上限', desc: '限制弹幕层的重绘频率，越低越省电', numeric: true, valueMap: FPS_MAP },
        createPresetRow('danmaku.safeTop', '顶部安全边距', DANMAKU_PRESETS.safe, (value) => `${value} px`, '相对画面顶端；0 表示贴着顶端'),
        createPresetRow('danmaku.safeBottom', '底部安全边距', DANMAKU_PRESETS.safe, (value) => `${value} px`),
      ],
    },
    {
      label: '发送弹幕',
      rows: [
        {
          type: 'switch',
          key: 'danmaku.localSend',
          title: '本地弹幕',
          desc: '所有平台的直播间聊天栏底部出现输入框；内容只在本机的弹幕层与聊天区显示，不接入平台的弹幕与聊天系统',
          confirm: {
            title: '开启本地弹幕',
            text: '输入框会在所有平台的直播间出现，发送的内容只显示在这台设备上，不会发送到平台，其他人看不到。纯本地娱乐功能。',
            okLabel: '开启',
          },
        },
      ],
    },
    {
      label: '性能',
      rows: [
        {
          type: 'select',
          key: 'danmaku.perf',
          title: '性能档位',
          desc: '弹幕密集时卡顿就往下调：流畅档降低画布精度，极速档再关描边、缩小弹幕间隔并收紧位图缓存',
          valueMap: PERF_MAP,
        },
        createPresetRow('danmaku.queueWait', '排队等待上限', DANMAKU_PRESETS.queueWait, (value) => `${(value / 1000).toFixed(1)} 秒`, '轨道全满时弹幕最多等这么久，超时的直接丢弃；调小更跟手，调大保留更多'),
        {
          type: 'select',
          key: 'danmaku.renderer',
          title: '渲染后端',
          desc: '自动依次尝试 DOM 合成、WebGPU、Canvas 2D；DOM 把每条弹幕的位移交给合成器线程，显卡与内存开销最低',
          valueMap: RENDERER_MAP,
        },
        {
          type: 'select',
          key: 'danmaku.texCache',
          title: '位图缓存',
          desc: '缓存已光栅化的弹幕文字，命中就不重画；调小更省内存，文字差异大时重画变多',
          numeric: true,
          valueMap: TEX_CACHE_MAP,
        },
      ],
    },
    {
      label: '聊天区',
      rows: [
        {
          type: 'switch',
          key: 'chat.showScInChat',
          title: '在聊天区显示 SC 与礼物',
          desc: '统一控制 B 站 SC、斗鱼大礼物与舰长 / 钻粉播报；关闭后聊天区不插入这类行，SC 页签、浮动卡与弹幕层不受影响',
        },
        {
          type: 'select',
          key: 'chat.maxMessages',
          title: '聊天记录上限',
          desc: '本次进房保留的消息条数，翻记录时用；超出后成批丢弃最早的',
          numeric: true,
          valueMap: { 20000: '2 万条', 10000: '1 万条', 5000: '5000 条', 1000: '1000 条' },
        },
      ],
    },
    {
      label: '重复弹幕',
      rows: [
        {
          type: 'switch',
          key: 'danmaku.merge',
          title: '重复弹幕合并',
          desc: '同一条弹幕在屏上只留一条，尾部标 ×N 并随新消息增长，离开屏幕后从 ×1 重新计数；与重复过滤互斥，开启时判定模式、判定窗口与过滤步长都不生效',
          disabled: getSetting('danmaku.dedupe'),
        },
        {
          type: 'switch',
          key: 'danmaku.dedupe',
          title: '重复过滤',
          desc: '窗口内重复到第 N 条起直接丢弃，不上屏；与重复弹幕合并互斥',
          disabled: getSetting('danmaku.merge'),
        },
        {
          type: 'select',
          key: 'danmaku.dedupeMode',
          title: '判定模式',
          desc: '重复过滤的判定口径：按内容只比正文，按用户只比昵称；重复弹幕合并固定按内容合并',
          valueMap: { content: '按内容', user: '按用户' },
          disabled: getSetting('danmaku.merge'),
        },
        { ...createPresetRow('danmaku.dedupeWindow', '判定窗口', DANMAKU_PRESETS.dedupeWindow, (value) => `${value} 秒`, '重复判定的时间范围，超出后重新计数'), disabled: getSetting('danmaku.merge') },
        { ...createPresetRow('danmaku.dedupeStep', '过滤步长', DANMAKU_PRESETS.dedupeStep, (value) => `${value}`, '窗口内重复到第几条开始丢，2 表示第二条就丢，后面的也一起丢'), disabled: getSetting('danmaku.merge') },
      ],
    },
    { label: '提示', rows: [{ type: 'info', title: '即时生效', desc: '修改会立即保存，并在当前/下一个直播间生效', value: '已保存到本机' }] },
  ];
  // 发送弹幕默认隐藏，需在「关于」页连点版本号 7 次解锁。
  if (getSetting('danmaku.sendUnlocked')) {
    groups.push({
      label: '平台发送（实验）',
      rows: [
        {
          type: 'switch',
          key: 'danmaku.sendEnabled',
          title: '允许发送弹幕',
          desc: '开启后哔哩哔哩直播间的聊天栏底部出现输入框，发送前还会再确认一次；仅支持纯文本',
        },
        {
          type: 'info',
          title: '需要登录',
          desc: '发弹幕用的是账号 Cookie，未登录或登录态失效时会直接失败，不会静默吞掉',
          value: '账号管理',
        },
      ],
    });
  }
  return groups;
}
