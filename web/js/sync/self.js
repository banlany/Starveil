// 本机设备名：观看记录、统计与局域网广播都用它。
import { appendSection, buttonHtml, escapeHtml } from '../pages/settings/shared.js';
import { api } from '../data/api/index.js';
import { DEVICE_NAME_LIMIT, localDeviceName, setLocalDeviceName } from '../data/device.js';
import { paintNote } from './notes.js';

export function paintDevice(content) {
  const card = document.createElement('div');
  card.className = 'tool-card';
  const typedName = localDeviceName();
  card.innerHTML = `
    <p>给这台设备起个名字。观看记录与统计按设备分开算，同一局域网里的其他设备也会看到这个名字。</p>
    <div class="sync-form">
      <label class="sync-field"><span>设备名</span>
        <input class="input" id="device-name" maxlength="${DEVICE_NAME_LIMIT}" placeholder="例如：宿舍台式、客厅平板" value="${escapeHtml(typedName)}" /></label>
    </div>
    <div class="tool-actions">
      ${buttonHtml({ label: '保存设备名', variant: typedName ? '' : 'primary', icon: 'check', iconSize: 16, id: 'device-save' })}
    </div>
    <div id="device-state"></div>`;
  appendSection(content, '本机设备', card);
  const deviceState = card.querySelector('#device-state');
  card.querySelector('#device-save').addEventListener('click', async () => {
    const input = card.querySelector('#device-name');
    const name = setLocalDeviceName(input.value);
    if (!name) {
      paintNote(deviceState, '设备名不能为空', 'error');
      return;
    }
    input.value = name;
    // 局域网广播也用这个名字；服务没起来时忽略，下次进本页会再同步。
    await api.lanSyncSetName(name).catch(() => {});
    paintNote(deviceState, `这台设备叫「${name}」`, 'success');
  });
}
