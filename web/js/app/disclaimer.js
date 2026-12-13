// 首次启动的免责声明。
import { api } from '../data/api/index.js';
import { saveSettings, state } from '../data/store/index.js';
import { openModal, showToast } from '../ui/components/index.js';

export function showDisclaimer() {
  if (state.settings.disclaimerAccepted) return;
  const body = document.createElement('div');
  body.innerHTML = `
    <p class="modal-text">欢迎使用 Starveil。本应用是一个聚合直播客户端，用于学习和研究桌面端开发。</p>
    <p class="modal-text" style="margin-top:10px">应用不提供、不存储、不转播任何直播内容；所有视频流、弹幕、封面与商标均归各直播平台及主播所有。请遵守所在地区法律法规和各平台服务条款。</p>
    <p class="modal-text" style="margin-top:10px">继续使用即表示你已阅读并同意上述说明。若你不希望自己的直播间被展示，请通过平台渠道处理。</p>`;
  openModal({
    title: '免责声明',
    subtitle: '首次使用前请阅读',
    width: 480,
    body,
    actions: [
      { label: '退出应用', kind: 'ghost', onClick: () => api.quitApp().catch(() => window.close()) },
      {
        label: '已阅读并同意',
        kind: 'primary',
        onClick: () => {
          state.settings.disclaimerAccepted = true;
          state.settings.firstRun = false;
          saveSettings();
          showToast('欢迎使用 Starveil', 'success');
        },
      },
    ],
    onClose: () => {},
  });
}
