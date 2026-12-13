// 设置分区：appearance
import { applyCustomTitlebar } from '../../../ui/titlebar.js';
import { DEFAULT_SKIN_ID, IS_MOBILE, OVERRIDE_GROUPS, api, applySkin, applyTheme, confirmDialog, currentSkin, getSetting, installSkinPack, pickJsonFile, removeSkinPack, saveJsonFile, setSetting, skinAccents, skinAllowsAccent, skinAllowsFont, skinAllowsOverrides, skinModes, state, templatePack, showToast } from '../shared.js';

export function appearanceSection(ctx, repaint) {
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
                showToast(`安装失败：${result.error}`, 'error');
                return;
              }
              await applySkin(result.pack.id);
              repaint();
              showToast(`已安装「${result.pack.name}」`, 'success');
            } catch (error) {
              showToast(`安装失败：${error?.message || error}`, 'error');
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
            if (saved.ok) showToast(saved.where ? `已导出到 ${saved.where}` : '皮肤包已导出', 'success');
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
              showToast('皮肤包已删除', 'success');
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
