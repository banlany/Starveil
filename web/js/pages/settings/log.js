import { api, buttonHtml, icon, IS_MOBILE, confirmDialog, openMenu, openModal, showToast } from './shared.js';

export function openLogPanel() {
  const body = document.createElement('div');
  body.className = 'log-panel';
  body.innerHTML = `
    <div class="log-bar">
      <div class="log-toggle"><span>记录日志</span><button class="switch log-switch" role="switch" aria-checked="true" aria-label="记录日志"></button></div>
      <span class="log-path"></span>
      <div class="log-actions">
        <button class="select-btn small log-level" aria-haspopup="menu" aria-label="日志级别"><span class="log-level-value">信息</span>${icon('chevronDown', 14)}</button>
        ${buttonHtml({ label: '复制', variant: 'ghost', small: true, className: 'log-copy' })}
        ${buttonHtml({ label: IS_MOBILE ? '分享' : '打开目录', variant: 'ghost', small: true, className: 'log-export' })}
        ${buttonHtml({ label: '清空', variant: 'ghost', small: true, danger: true, className: 'log-clear' })}
      </div>
    </div>
    <pre class="log-view"></pre>`;

  const pathLabel = body.querySelector('.log-path');
  const level = body.querySelector('.log-level');
  const enabledButton = body.querySelector('.log-switch');
  const view = body.querySelector('.log-view');
  let text = '';
  let filePath = '';
  let enabled = true;

  const paintPath = () => {
    const label = filePath || '当前平台没有日志文件';
    pathLabel.textContent = enabled ? label : `已停止记录 · ${label}`;
    pathLabel.title = filePath;
  };
  const paintEnabled = (on) => {
    enabled = on;
    enabledButton.setAttribute('aria-checked', String(on));
    body.classList.toggle('is-log-off', !on);
    paintPath();
  };

  const paint = (value) => {
    text = value || '';
    view.textContent = text || '还没有日志。';
    view.scrollTop = view.scrollHeight;
  };
  const reload = () => {
    api.readLog(300).then(paint).catch((error) => paint(String(error)));
  };
  reload();

  api.logPath()
    .then((path) => {
      filePath = path || '';
      paintPath();
    })
    .catch(() => {});
  api.logEnabled().then(paintEnabled).catch(() => {});

  enabledButton.addEventListener('click', async () => {
    const next = !enabled;
    try {
      paintEnabled(await api.setLogEnabled(next));
      showToast(next ? '已开启记录日志' : '已停止记录日志', 'success');
      reload();
    } catch (error) {
      showToast(String(error), 'error');
    }
  });
  // 级别用自绘菜单，与二级页的 select 行同一套（菜单会挂进弹窗，不受遮罩影响）。
  const LEVELS = { debug: '调试', info: '信息', warn: '警告', error: '错误' };
  const levelText = level.querySelector('.log-level-value');
  let levelValue = 'info';
  const paintLevel = (value) => {
    levelValue = LEVELS[value] ? value : 'info';
    levelText.textContent = LEVELS[levelValue];
  };
  api.logLevel().then(paintLevel).catch(() => {});

  level.addEventListener('click', () => {
    openMenu(
      level,
      Object.entries(LEVELS).map(([value, label]) => ({
        label,
        active: value === levelValue,
        onClick: async () => {
          if (value === levelValue) return;
          try {
            paintLevel(await api.setLogLevel(value));
            showToast(`日志级别：${LEVELS[levelValue]}`, 'success');
            reload();
          } catch (error) {
            showToast(String(error), 'error');
          }
        },
      }))
    );
  });

  body.querySelector('.log-copy').addEventListener('click', async () => {
    try {
      await api.copyText(text);
      showToast('日志已复制', 'success');
    } catch (error) {
      showToast(String(error), 'error');
    }
  });

  body.querySelector('.log-export').addEventListener('click', async () => {
    try {
      if (IS_MOBILE) {
        await api.shareLogText(text);
      } else {
        showToast(`已打开：${await api.openLogDir()}`, 'success');
      }
    } catch (error) {
      showToast(String(error), 'error');
    }
  });

  body.querySelector('.log-clear').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '清空日志',
      text: '当前日志与上一份轮转文件都会删除，确定吗？',
      okLabel: '清空',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.clearLog();
      reload();
      showToast('日志已清空', 'success');
    } catch (error) {
      showToast(String(error), 'error');
    }
  });

  openModal({
    title: '运行日志',
    subtitle: '最近 300 行；单文件超过 512KB 轮转为 .1，只留上一份',
    width: IS_MOBILE ? 420 : 780,
    className: 'log-modal',
    body,
    actions: [{ label: '关闭', kind: 'primary' }],
  });
}

// 许可与致谢：内容与仓库根目录的 THANKS.md 保持一致，改一处要同步改另一处。
