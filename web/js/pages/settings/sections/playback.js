// 设置分区：playback
import { SCALE_MODES, objectFitFor } from '../../../room/config.js';
import { BUFFER_PRESETS, IS_MOBILE, api, showToast } from '../shared.js';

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

// 画面尺寸：直接把 object-fit 写到元素上，重开直播间再从设置里读。
function applyScaleMode(mode) {
  const player = document.getElementById('player');
  if (player) player.style.objectFit = objectFitFor(mode);
}

export function playbackSection(ctx, repaint) {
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
                    .then(() => showToast('重启后生效', 'success'))
                    .catch((error) => showToast(String(error), 'error'));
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
            // 改默认清晰度时清掉各平台记住的档位；键面前缀与 room/config.js 的 QUALITY_KEY 一致。
            for (const key of Object.keys(localStorage)) {
              if (key.startsWith('simple-live.quality.')) localStorage.removeItem(key);
            }
            showToast('默认清晰度已更新，进入直播间时生效');
          },
        },
        {
          type: 'select',
          key: 'player.buffer',
          title: '播放缓冲',
          desc: '觉得画面比弹幕慢好几秒就选低延迟；网络一般时保持标准。改完重新进直播间生效。',
          valueMap: Object.fromEntries(Object.entries(BUFFER_PRESETS).map(([key, preset]) => [key, preset.label])),
          onChange: (value) => showToast(`已切到「${BUFFER_PRESETS[value]?.label || value}」，重新进入直播间生效`),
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
      rows: [{ type: 'info', title: '平台差异', desc: '虎牙不提供贡献榜；抖音搜索需要登录；快手弹幕只有评论，快手搜索可能暂时不可用，且不支持按昵称搜索主播', value: '五站可选' }],
    },
  ];
}
