// 各设置分区的行配置：每个分区返回一组 { label, rows }，由 rows.js 画成实际控件。
import { BUFFER_PRESETS, DANMAKU_PRESETS, DANMAKU_SPEED_OPTIONS, DEFAULT_SKIN_ID, FPS_MAP, IS_MOBILE, OVERRIDE_GROUPS, PERF_MAP, PLATFORM_META, RENDERER_MAP, TEX_CACHE_MAP, api, applySkin, applyTheme, confirmDialog, currentSkin, getSetting, installSkinPack, pickJsonFile, presetRow, radioGroup, removeSkinPack, saveJsonFile, setSetting, skinAccents, skinAllowsAccent, skinAllowsFont, skinAllowsOverrides, skinModes, state, templatePack, toast } from './shared.js';
import { SCALE_MODES, objectFitFor } from '../../room/config.js';
import { blockKeywordsOf, openBlockKeywordsDialog } from '../../ui/block-keywords.js';
import { dropAllPages, keepTime, pageCount, sweepPages } from '../../app/pager.js';
import { pagePathLabel } from '../../app/pager.js';
import { applyCustomTitlebar } from '../../ui/titlebar.js';
// ---------------------------------------------------------------- 各详情页 schema

// 当前 WebView 实际使用的 GPU：ANGLE 字符串里取设备名。
function currentRendererName() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const raw = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    const angled = /^ANGLE \([^,]+,\s*(.+)\)$/.exec(raw);
    const name = angled ? angled[1] : raw;
    return name
      .replace(/\s*\(0x[0-9A-Fa-f]+\)/, '')
      .replace(/\s*(Direct3D11|D3D11|Direct3D9|OpenGL|Vulkan|Metal).*$/, '')
      .trim();
  } catch {
    return '';
  }
}

export function detailSections(key, ctx, repaint) {
  switch (key) {
    case 'appearance': {
      const skinId = currentSkin().id;
      const modes = skinModes(skinId);
      const locked = modes.length === 1;
      const accentLocked = !skinAllowsAccent(skinId);
      const fontLocked = !skinAllowsFont(skinId);
      const overrideLocked = !skinAllowsOverrides(skinId);
      const overrideOn = getSetting('appearance.overridesEnabled') !== false;
      const LOCKED_HINT = '当前皮肤只提供一套配色，明暗随皮肤固定；换一套支持双主题的皮肤即可切换';
      return [
        {
          label: '皮肤',
          rows: [{ type: 'skin' }],
        },
        {
          label: '皮肤包',
          rows: [
            {
              type: 'action',
              kind: 'run',
              actionIcon: 'download',
              title: '安装皮肤包',
              desc: '从 JSON 文件安装；同 id 覆盖，安装后立即切换',
              onClick: (ctx, repaint) => pickJsonFile(async (file) => {
                try {
                  const result = installSkinPack(JSON.parse(await file.text()));
                  if (!result.ok) {
                    toast(`安装失败：${result.error}`, 'error');
                    return;
                  }
                  await applySkin(result.pack.id);
                  repaint();
                  toast(`已安装「${result.pack.name}」`, 'success');
                } catch (error) {
                  toast(`安装失败：${error?.message || error}`, 'error');
                }
              }),
            },
            {
              type: 'action',
              kind: 'run',
              actionIcon: 'upload',
              title: '导出当前皮肤',
              desc: '内置皮肤导出空白模板，皮肤包导出原文；改完 vars 再装回来',
              onClick: async () => {
                const skin = currentSkin();
                const pack = skin.base ? skin : templatePack(skin);
                const saved = await saveJsonFile(`starveil-skin-${skin.id}.json`, pack);
                if (saved.ok) toast(saved.where ? `已导出到 ${saved.where}` : '皮肤包已导出', 'success');
              },
            },
            ...(currentSkin().base
              ? [{
                type: 'action',
                title: '删除当前皮肤包',
                desc: '从本机移除；同步包只带皮肤 id，包本体不跨设备',
                onClick: async (ctx, repaint) => {
                  const skin = currentSkin();
                  const ok = await confirmDialog({
                    title: '删除皮肤包',
                    text: `「${skin.name}」将从本机移除。`,
                    okLabel: '删除',
                    danger: true,
                  });
                  if (!ok) return;
                  removeSkinPack(skin.id);
                  await applySkin(DEFAULT_SKIN_ID);
                  repaint();
                  toast('皮肤包已删除', 'success');
                },
              }]
              : []),
          ],
        },
        {
          label: '显示主题',
          rows: [
            {
              type: 'radioGroup',
              key: 'appearance.theme',
              title: '当前主题',
              // 只列出皮肤支持的明暗档；单档皮肤这一行不可点，存的偏好留着不动。
              lockedValue: locked ? modes[0] : '',
              options: [
                ...(locked ? [] : [{ label: '跟随系统', value: 'system', desc: '随系统的深色/浅色设置自动切换' }]),
                ...(modes.includes('light') ? [{ label: '浅色模式', value: 'light', desc: locked ? LOCKED_HINT : '' }] : []),
                ...(modes.includes('dark') ? [{ label: '深色模式', value: 'dark', desc: locked ? LOCKED_HINT : '' }] : []),
              ],
              onChange: () => {
                state.settings.theme = getSetting('appearance.theme');
                applyTheme();
              },
            },
          ],
        },
        {
          label: '主题颜色',
          rows: accentLocked
            ? [{ type: 'info', title: '主题色', desc: '这套皮肤固定主题色，不提供色板与自定义色', value: skinAccents(skinId)[0].name }]
            : [{ type: 'colors' }],
        },
        ...(!IS_MOBILE
          ? [{
            label: '界面字体',
            rows: fontLocked
              ? [{ type: 'info', title: '字体', desc: '这套皮肤固定字体，不提供界面字体选择', value: '跟随皮肤' }]
              : [{
                type: 'font',
                key: 'appearance.font',
                title: '字体',
                desc: '作用于整个界面与标题；字体里没有的字回落到皮肤自带字体',
                followLabel: '跟随皮肤',
              }],
          }]
          : []),
        {
          label: '卡片大小',
          rows: [{
            type: 'radioGroup',
            key: 'appearance.cardSize',
            title: '当前尺寸',
            options: [
              { label: '小', value: 'small', desc: '一屏放更多卡片，缩略图与标题更小' },
              { label: '标准', value: 'medium', desc: '默认尺寸，卡片宽度随窗口自适应' },
              { label: '大', value: 'large', desc: '卡片更宽，缩略图与标题更大' },
            ],
          }],
        },
        {
          label: '界面字号',
          rows: [{
            type: 'radioGroup',
            key: 'appearance.fontSize',
            title: '当前字号',
            options: [
              { label: '小', value: 'small', desc: '约为标准的 92%' },
              { label: '标准', value: 'normal', desc: '默认字号' },
              { label: '大', value: 'large', desc: '约为标准的 108%' },
              { label: '特大', value: 'xlarge', desc: '约为标准的 116%，适合高分屏或远距离观看' },
            ],
          }],
        },
        {
          label: '动效',
          rows: [{
            type: 'radioGroup',
            key: 'appearance.motion',
            title: '当前动效',
            options: [
              { label: '完整', value: 'full', desc: '保留全部过渡、入场与加载动画' },
              { label: '精简', value: 'reduced', desc: '过渡减半，去掉入场位移与循环动画' },
              { label: '关闭', value: 'off', desc: '只关界面动效，不影响弹幕与播放' },
            ],
          }],
        },
        {
          label: '高级外观',
          rows: overrideLocked
            ? [{ type: 'info', title: '自定义', desc: '这套皮肤固定形状、间距与动效，不提供高级外观调整', value: '跟随皮肤' }]
            : [
              {
                type: 'switch',
                key: 'appearance.overridesEnabled',
                title: '自定义形状、间距与动效',
                desc: '关闭后回到皮肤自带取值，调整过的数值保留',
              },
              ...(overrideOn
                ? [
                  ...OVERRIDE_GROUPS.flatMap((group) => group.items.map((item) => ({
                    type: 'override',
                    item,
                    title: `${group.label} · ${item.label}`,
                  }))),
                  {
                    type: 'action',
                    kind: 'run',
                    title: '恢复皮肤默认值',
                    desc: '清除全部覆盖项，回到当前皮肤自带的取值',
                    onClick: () => setSetting('appearance.overrides', {}),
                  },
                ]
                : []),
            ],
        },
        // 屏幕方向只有移动端有意义：桌面窗口的尺寸方向由用户自己拖。
        ...(IS_MOBILE
          ? [{
            label: '屏幕方向',
            rows: [
              {
                type: 'radioGroup',
                key: 'appearance.orientation',
                title: '当前方向',
                options: [
                  { label: '自动', value: 'auto', desc: '跟随设备重力方向旋转' },
                  { label: '固定竖屏', value: 'portrait', desc: '手机转成横向时也保持竖屏' },
                  { label: '固定横屏', value: 'landscape', desc: '适合看直播，画面更大' },
                ],
                onChange: (value) => {
                  api.setScreenOrientation(value).catch((error) => console.warn('设置屏幕方向失败', error));
                },
              },
            ],
          },
          {
            label: '重力感应',
            rows: [
              {
                type: 'switch',
                key: 'appearance.gravityRotation',
                title: '启用重力感应旋屏',
                desc: '可通过重力感应翻转全屏画面；另一条长边朝下时自动反向，关闭后固定一个方向',
              },
            ],
          }]
          : [{
            label: '窗口',
            rows: [
              { type: 'switch', key: 'other.rememberWindow', title: '记住窗口大小和位置', desc: '下次启动时恢复上次的窗口尺寸' },
              {
                type: 'switch',
                key: 'other.customTitlebar',
                title: '自绘标题栏',
                desc: '跟随主题配色；关闭后改用系统标题栏，由系统绘制边框与标题',
                onChange: () => applyCustomTitlebar(),
              },
            ],
          }]),
      ];
    }
    case 'home':
      return [
        {
          label: '首页内容',
          rows: [
            {
              type: 'select',
              key: 'home.platform',
              title: '默认平台',
              desc: '启动时进入的平台，切换标签不会改动它',
              valueMap: Object.fromEntries(Object.entries(PLATFORM_META).map(([id, meta]) => [id, meta.name])),
              onChange: (value) => ctx.selectPlatform(value, { silent: true }),
            },
            { type: 'switch', key: 'home.autoRefresh', title: '回到首页时自动刷新', desc: '关闭后保留上次的推荐列表，点刷新才重新请求' },
            { type: 'switch', key: 'home.showMore', title: '显示「加载更多」', desc: '关闭后只显示首屏推荐，不再自动追加下一页' },
          ],
        },
        { label: '排序', rows: [{ type: 'info', title: '推荐排序', desc: '按平台默认热度排序', value: '人气优先' }] },
      ];
    case 'playback': {
      return [
        {
          label: '播放器',
          rows: [
            ...(IS_MOBILE
              ? []
              : [
                  {
                    type: 'select',
                    key: 'player.gpu',
                    title: '图形设备',
                    desc: '重启后生效；软件渲染只在画面异常时用',
                    valueMap: {
                      auto: '自动（跟随系统）',
                      low: '核显',
                      high: '独立显卡',
                      off: '关闭硬件加速',
                    },
                    onChange: (mode) => {
                      api.setGpuMode(mode)
                        .then(() => toast('重启后生效', 'success'))
                        .catch((error) => toast(String(error), 'error'));
                    },
                  },
                  { type: 'info', title: '当前渲染器', value: currentRendererName() || '未知' },
                ]),
            { type: 'switch', key: 'player.rememberQuality', title: '记住清晰度', desc: '同一平台下次进入直播间时沿用上次选择' },
            {
              type: 'select',
              key: 'player.defaultQuality',
              title: '默认清晰度',
              desc: '没有记住的清晰度时按这里选；平台没提供对应档位时退回平台默认档',
              valueMap: {
                auto: '跟随平台',
                highest: '最高清晰度',
                // 键名不能是纯数字，否则对象键按数值排序会打乱菜单顺序。
                fullhd: '1080P 优先',
                hd: '720P 优先',
                sd: '480P 优先',
                smooth: '流畅优先',
              },
              onChange: () => {
                // 改默认清晰度时清掉各平台记住的档位；键面前缀与 room.js 一致。
                for (const key of Object.keys(localStorage)) {
                  if (key.startsWith('simple-live.quality.')) localStorage.removeItem(key);
                }
                toast('默认清晰度已更新，进入直播间时生效');
              },
            },
            {
              type: 'select',
              key: 'player.buffer',
              title: '播放缓冲',
              desc: '觉得画面比弹幕慢好几秒就选低延迟；网络一般时保持标准。改完重新进直播间生效。',
              valueMap: Object.fromEntries(Object.entries(BUFFER_PRESETS).map(([key, preset]) => [key, preset.label])),
              onChange: (value) => toast(`已切到「${BUFFER_PRESETS[value]?.label || value}」，重新进入直播间生效`),
            },
            { type: 'switch', key: 'player.autoSwitchLine', title: '播放失败自动换线', desc: '当前线路连续失败时自动尝试下一条' },
            { type: 'switch', key: 'player.autoRefresh', title: '直播流自动刷新', desc: '长时间播放后重新获取直链，避免地址过期' },
            { type: 'switch', key: 'player.forceHttps', title: '强制 HTTPS', desc: '把平台下发的 http 链接改为 https（部分 CDN 不支持时请关闭）' },
            { type: 'select', key: 'player.scaleMode', title: '画面尺寸', valueMap: Object.fromEntries(SCALE_MODES), onChange: (value) => applyScaleMode(value) },
          ],
        },
        {
          label: '直播间',
          rows: [
            { type: 'switch', key: 'player.autoFullscreen', title: '进入直播间自动全屏' },
            { type: 'switch', key: 'player.muteOnStart', title: '进入直播间默认静音' },
            { type: 'switch', key: 'live.autoSwitchNext', title: '关播后自动换下一个', desc: '当前房间确认下播后，自动切到关注列表里的下一个直播间' },
            { type: 'switch', key: 'live.allowBackground', title: '允许后台继续播放', desc: '窗口失去焦点时保持视频与弹幕连接' },
            { type: 'switch', key: 'live.gesture', title: '手势调节音量 / 亮度', desc: '触屏：左半屏上下滑调亮度，右半屏调音量；桌面：画面上滚动滚轮调音量' },
            // 滚轮只在桌面生效，移动端不显示这一项。
            ...(IS_MOBILE
              ? []
              : [
                  {
                    type: 'stepInput',
                    key: 'live.wheelStep',
                    title: '滚轮调音量步进',
                    desc: '滚轮滚一格增减的音量',
                    min: 1,
                    max: 50,
                    unit: '%',
                    steps: [-10, -1, 1, 10],
                  },
                ]),
            { type: 'switch', key: 'live.hideDanmakuOnMinimize', title: '最小化时隐藏弹幕' },
          ],
        },
        {
          label: '提示',
          rows: [{ type: 'info', title: '平台差异', desc: '虎牙不提供贡献榜；抖音、快手已支持观看与账号登录，弹幕暂未接入，快手搜索暂不可用', value: '五站可选' }],
        },
      ];
    }
    case 'danmaku': {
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
            presetRow('danmaku.area', '显示区域', DANMAKU_PRESETS.area, (value) => `${value}%`, '弹幕占据播放器顶部的高度比例'),
            presetRow('danmaku.lines', '显示几行', DANMAKU_PRESETS.lines, (value) => `${value} 行`, '按区域优先，超出可用高度时自动收紧'),
            { type: 'switch', key: 'danmaku.emoji', title: '显示弹幕表情', desc: '关闭后按带中括号的表情代码显示；Unicode emoji 不受影响' },
            presetRow('danmaku.bigEmojiLines', '大表情大小', DANMAKU_PRESETS.bigEmoji, (value) => `${value} 行`, '只能单独发送的大表情占几行高；占几行就预留几条弹幕轨道，旁边的弹幕会自动让开'),
            { type: 'select', key: 'danmaku.speed', title: '滚动速度', desc: '固定像素速度，不随屏幕大小变化', numeric: false, valueMap: Object.fromEntries(DANMAKU_SPEED_OPTIONS.map(({ value, label }) => [value, label])) },
            presetRow('danmaku.opacity', '不透明度', DANMAKU_PRESETS.opacity, (value) => `${value}%`),
            presetRow('danmaku.font', '字体大小', DANMAKU_PRESETS.font, (value) => `${value} px`),
            ...(IS_MOBILE ? [] : [{ type: 'font', key: 'danmaku.fontFamily', title: '字体', desc: '作用于弹幕画布与右侧聊天列表', followLabel: '跟随界面' }]),
            { type: 'select', key: 'danmaku.weight', title: '字体粗细', numeric: true, valueMap: { 300: '极细', 400: '很细', 500: '正常', 600: '小粗', 700: '偏粗', 800: '很粗', 900: '极粗' } },
            { type: 'switch', key: 'danmaku.stroke', title: '弹幕描边' },
            presetRow('danmaku.strokeWidth', '描边宽度', DANMAKU_PRESETS.strokeWidth, (value) => `${value} px`),
            { type: 'select', key: 'danmaku.fps', title: '帧率上限', desc: '限制弹幕层的重绘频率，越低越省电', numeric: true, valueMap: FPS_MAP },
            presetRow('danmaku.safeTop', '顶部安全边距', DANMAKU_PRESETS.safe, (value) => `${value} px`, '相对画面顶端；0 表示贴着顶端'),
            presetRow('danmaku.safeBottom', '底部安全边距', DANMAKU_PRESETS.safe, (value) => `${value} px`),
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
            presetRow('danmaku.queueWait', '排队等待上限', DANMAKU_PRESETS.queueWait, (value) => `${(value / 1000).toFixed(1)} 秒`, '轨道全满时弹幕最多等这么久，超时的直接丢弃；调小更跟手，调大保留更多'),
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
            { ...presetRow('danmaku.dedupeWindow', '判定窗口', DANMAKU_PRESETS.dedupeWindow, (value) => `${value} 秒`, '重复判定的时间范围，超出后重新计数'), disabled: getSetting('danmaku.merge') },
            { ...presetRow('danmaku.dedupeStep', '过滤步长', DANMAKU_PRESETS.dedupeStep, (value) => `${value}`, '窗口内重复到第几条开始丢，2 表示第二条就丢，后面的也一起丢'), disabled: getSetting('danmaku.merge') },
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
    case 'follow':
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
    case 'other': {
      const ttl = Math.round(keepTime() / 60000);
      const kept = pageCount();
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
                toast('已释放保留的页面');
              },
            },
          ],
        },
      ];
    }
    default:
      return [{ label: '设置', rows: [{ type: 'info', title: '这个页面还在整理中', value: '' }] }];
  }
}

function applyScaleMode(mode) {
  const player = document.getElementById('player');
  if (player) player.style.objectFit = objectFitFor(mode);
}
