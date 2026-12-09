import {
  api,
  collectAccounts,
  getSetting,
  loadFollow,
  loadSearchHistory,
  loadStats,
  setSetting,
  state,
  icon,
  buildBundle,
  confirmDialog,
  escapeHtml,
  saveJsonFile,
  toast,
  formatBytes,
  bundleScopeNote,
  pickJsonFile,
  describeImport,
  describeBundleContents,
  applyImport,
  btn,
  webdavUrl,
} from '../pages/settings/shared.js';
import { loadBlocked } from '../blocked.js';
import { DEVICE_NAME_LIMIT, localDeviceName, setLocalDeviceName } from '../device.js';
import { segGroup } from '../controls.js';

const NOTE_TONE = {
  error: { cls: ' error', icon: 'info' },
  warn: { cls: ' warn', icon: 'info' },
  success: { cls: ' success', icon: 'check' },
  pending: { cls: ' pending', icon: 'refresh' },
};

/// 页内结果提示：失败红、警告黄、成功绿、进行中转圈，说明类用默认底色。
function paintNote(container, text, tone = 'info') {
  const { cls, icon: name } = NOTE_TONE[tone] || { cls: '', icon: 'info' };
  container.innerHTML = `<div class="pill-note${cls}">${icon(name, 16)}<div>${escapeHtml(text)}</div></div>`;
}

/// 请求期间禁用按钮并显示转圈图标，返回后恢复原文案。
async function withBusy(button, label, task) {
  const html = button.innerHTML;
  button.disabled = true;
  button.classList.add('is-loading');
  button.innerHTML = `${icon('refresh', 16)} ${label}`;
  try {
    return await task();
  } finally {
    button.disabled = false;
    button.classList.remove('is-loading');
    button.innerHTML = html;
  }
}

/// 异常转一句可读原因：去掉 Error 前缀，把请求库与 JSON 解析的原文换成直白说法。
function failureReason(error) {
  const raw = String(error?.message ?? error ?? '').replace(/^Error:\s*/, '');
  if (!raw) return '未知错误';
  if (/is not valid JSON|Unexpected token/i.test(raw)) return '内容不是 JSON';
  if (/error sending request|error trying to connect|dns error|connection refused/i.test(raw)) {
    const url = raw.match(/https?:\/\/[^\s)）：，。]+/)?.[0];
    return url ? `连不上 ${url}，检查地址与网络` : '连不上服务器，检查地址与网络';
  }
  if (/timed? ?out/i.test(raw)) return '等待响应超时';
  return raw;
}

function paintSyncScope(content, repaint) {
  const scope = getSetting('sync', {}) || {};
  const followsOn = scope.includeFollows !== false;
  const historyOn = scope.includeHistory !== false;
  const appearanceOn = scope.includeAppearance !== false;
  const danmakuOn = scope.includeDanmaku !== false;
  const shieldOn = scope.includeShield !== false;
  const blockedOn = scope.includeBlocked !== false;
  const accountsOn = scope.includeAccounts === true;

  const card = document.createElement('div');
  card.className = 'tool-card';
  card.innerHTML = `
    <h3>同步内容</h3>
    <p>决定「局域网同步」和「WebDAV 同步」打包时带哪些数据。本机备份是导出到自己磁盘上的文件，
       始终包含全部内容，不受这里影响。</p>
    <div class="sync-form">
      <div class="sync-toggles">
        <div class="sync-toggle"><span>同步关注与书签</span>
          <button class="switch" id="sync-inc-follows" aria-checked="${followsOn}"></button></div>
        <div class="sync-toggle"><span>同步观看记录与统计</span>
          <button class="switch" id="sync-inc-history" aria-checked="${historyOn}"></button></div>
        <div class="sync-toggle"><span>同步弹幕显示设置</span>
          <button class="switch" id="sync-inc-danmaku" aria-checked="${danmakuOn}"></button></div>
        <div class="sync-toggle"><span>同步弹幕屏蔽词</span>
          <button class="switch" id="sync-inc-shield" aria-checked="${shieldOn}"></button></div>
        <div class="sync-toggle"><span>同步屏蔽主播</span>
          <button class="switch" id="sync-inc-blocked" aria-checked="${blockedOn}"></button></div>
        <div class="sync-toggle"><span>同步皮肤与高级外观</span>
          <button class="switch" id="sync-inc-appearance" aria-checked="${appearanceOn}"></button></div>
        <div class="sync-toggle"><span>同步登录信息（Cookie）</span>
          <button class="switch" id="sync-inc-accounts" aria-checked="${accountsOn}"></button></div>
      </div>
    </div>
    <div id="sync-inc-note"></div>
    <div id="sync-inc-warn"></div>`;
  content.appendChild(card);

  const note = card.querySelector('#sync-inc-note');
  const paintNote = (follows, appearance, danmaku, shield, blocked) => {
    const lines = [];
    if (!follows) lines.push('关注与书签不随包同步：对端保持自己的关注列表与分类书签。');
    if (!danmaku) lines.push('弹幕显示设置不随包同步：对端保持自己的字号、速度与渲染档位。');
    if (!shield) lines.push('屏蔽词不随包同步：对端保持自己的屏蔽开关与词表。');
    if (!blocked) lines.push('屏蔽主播不随包同步：对端保持自己的屏蔽名单。');
    if (!appearance) lines.push('外观不随包同步：对端保持自己的皮肤、明暗、主题色与高级外观。');
    note.innerHTML = lines
      .map((text) => `<div class="pill-note">${icon('info', 16)}<div>${escapeHtml(text)}</div></div>`)
      .join('');
  };
  paintNote(followsOn, appearanceOn, danmakuOn, shieldOn, blockedOn);

  const warn = card.querySelector('#sync-inc-warn');
  const paintWarn = (on) => {
    if (!on) {
      warn.innerHTML = '';
      return;
    }
    warn.innerHTML = `<div class="pill-note warn">${icon('info', 16)}<div>
      登录 Cookie 会写进同步包：WebDAV 上那份 JSON 谁拿到都能用，
      同一 Wi-Fi 下任何知道你地址的人也能从局域网同步端口<b>整包拉走</b>。
      只在完全信任的网络与网盘上用。</div></div>`;
  };
  paintWarn(accountsOn);

  for (const [id, key] of [
    ['sync-inc-follows', 'includeFollows'],
    ['sync-inc-history', 'includeHistory'],
    ['sync-inc-danmaku', 'includeDanmaku'],
    ['sync-inc-shield', 'includeShield'],
    ['sync-inc-blocked', 'includeBlocked'],
    ['sync-inc-appearance', 'includeAppearance'],
    ['sync-inc-accounts', 'includeAccounts'],
  ]) {
    card.querySelector(`#${id}`).addEventListener('click', (event) => {
      const button = event.currentTarget;
      const next = button.getAttribute('aria-checked') !== 'true';
      button.setAttribute('aria-checked', String(next));
      setSetting(`sync.${key}`, next);
      repaint();
    });
  }
}

// 「数据同步」页的局域网轮询定时器。页面级单例：进页启动、离页停掉。
let syncPollTimer = null;
// 重绘或离页时递增，作废仍在 await 中的启动与轮询流程。
let syncGeneration = 0;
function stopSyncTimers() {
  if (syncPollTimer) {
    clearInterval(syncPollTimer);
    syncPollTimer = null;
  }
}
/// 离开「数据同步」页：清定时器并停止局域网服务。
export function stopLanSync() {
  syncGeneration += 1;
  stopSyncTimers();
  api.lanSyncStop().catch(() => {});
}

export function paintSync(content, ctx, repaint) {
  // 重画前先清旧定时器，并作废上一轮尚未返回的请求。
  stopSyncTimers();
  const generation = ++syncGeneration;
  const alive = () => generation === syncGeneration;
  // ⓪ 本机设备：名字同时用于观看记录、统计与局域网广播。
  const deviceCard = document.createElement('div');
  deviceCard.className = 'tool-card';
  const typedName = localDeviceName();
  deviceCard.innerHTML = `
    <h3>本机设备</h3>
    <p>给这台设备起个名字。观看记录与统计按设备分开算，同一局域网里的其他设备也会看到这个名字。</p>
    <div class="sync-form">
      <label class="sync-field"><span>设备名</span>
        <input class="input" id="device-name" maxlength="${DEVICE_NAME_LIMIT}" placeholder="例如：宿舍台式、客厅平板" value="${escapeHtml(typedName)}" /></label>
    </div>
    <div class="tool-actions">
      ${btn({ label: '保存设备名', variant: typedName ? '' : 'primary', icon: 'check', iconSize: 16, id: 'device-save' })}
    </div>
    <div id="device-state"></div>`;
  content.appendChild(deviceCard);
  const deviceState = deviceCard.querySelector('#device-state');
  deviceCard.querySelector('#device-save').addEventListener('click', async () => {
    const input = deviceCard.querySelector('#device-name');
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

  // ① 本机备份：仍是原来的导出一份 JSON / 导入回来。
  const backup = document.createElement('div');
  backup.className = 'tool-card';
  backup.innerHTML = `
    <h3>本机数据备份</h3>
    <p>导出设置、关注列表、分类书签、屏蔽主播、观看记录、搜索历史、观看统计和登录信息为一个 JSON 文件；
       换机器或重装时可以再导入回来。</p>
    <div class="tool-actions">
      ${btn({ label: '导出备份', variant: 'primary', icon: 'upload', iconSize: 16, id: 'sync-export' })}
      ${btn({ label: '导入备份', icon: 'download', iconSize: 16, id: 'sync-import' })}
    </div>
    <div id="import-report"></div>`;
  const backupNote = document.createElement('div');
  backupNote.className = 'pill-note';
  backupNote.style.marginTop = '14px';
  backupNote.innerHTML = `${icon('info', 16)}<div>备份文件存在你自己的磁盘上，所以<b>含登录 Cookie 与 WebDAV 口令</b>（同步包不含这两项）。
      数据平时只在本机 localStorage 里，不上传服务器；导入会覆盖同名类别的数据。</div>`;
  backup.appendChild(backupNote);
  content.appendChild(backup);

  backup.querySelector('#sync-export').addEventListener('click', async () => {
    const payload = {
      version: 2,
      app: 'Starveil',
      exportedAt: new Date().toISOString(),
      settings: state.settings,
      // 走 store 读取，避免坏数据导致导出无反应。
      follows: loadFollow(),
      history: state.history,
      // 备份与同步包都带上这两项，否则换机后统计面板为空。
      search: loadSearchHistory(),
      stats: loadStats(),
      // 本机备份始终是完整的一份：屏蔽名单不受「同步内容」开关影响。
      blocked: loadBlocked(),
      // 登录信息（Cookie）一并导出，换机后导入即可恢复登录态。
      accounts: collectAccounts(),
    };
    const filename = `starveil-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const saved = await saveJsonFile(filename, payload);
    if (saved.ok) toast(saved.where ? `备份已导出到 ${saved.where}` : '备份已导出', 'success');
  });
  backup.querySelector('#sync-import').addEventListener('click', () => pickJsonFile(runImport));

  const report = backup.querySelector('#import-report');

  async function runImport(file) {
    try {
      const summary = await applyImport(JSON.parse(await file.text()));
      paintNote(report, `${describeImport(summary)}，正在重新载入…`, 'success');
      setTimeout(() => location.reload(), 900);
    } catch (error) {
      paintNote(report, `导入失败：${failureReason(error)}`, 'error');
    }
  }

  // ② 同步内容：决定局域网与 WebDAV 打包时带什么，开关改动后重绘。
  paintSyncScope(content, repaint);

  // ③ 局域网同步：同一 Wi-Fi 下自动发现并通过本机 HTTP 服务传输（src-tauri/src/lan_sync.rs）。
  const lan = document.createElement('div');
  lan.className = 'tool-card';
  lan.innerHTML = `
    <h3>局域网同步</h3>
    <p>同一 Wi-Fi 下打开了本页的设备会自动互相发现。只能把本机的配置推送给对方，
       数据只在两台设备之间传输。</p>
    <div class="lan-mode">
      <span>推送形式</span>
    </div>
    <p class="lan-mode-hint" id="lan-mode-hint"></p>
    <div class="lan-self" id="lan-self"></div>
    <div class="lan-peers" id="lan-peers"></div>
    <div class="lan-manual">
      <input class="input" id="lan-address" placeholder="没找到？手动填对方地址，如 192.168.1.20:23244" />
      ${btn({ label: '连接', icon: 'link', iconSize: 16, id: 'lan-connect' })}
    </div>
    <div id="lan-state"></div>`;
  content.appendChild(lan);
  const lanScope = document.createElement('div');
  lanScope.style.marginTop = '14px';
  lanScope.innerHTML = bundleScopeNote();
  lan.appendChild(lanScope);

  const lanSelf = lan.querySelector('#lan-self');
  const lanPeers = lan.querySelector('#lan-peers');
  const lanState = lan.querySelector('#lan-state');

  // 推送形式：合并取并集，覆盖整份替换对方那份。选择只在本次会话里记着。
  const MODE_HINTS = {
    merge:
      '合并：关注、分类书签、屏蔽主播、屏蔽词、观看记录、搜索历史与观看统计取并集，两边独有的都保留；设置、外观与登录信息按本机覆盖。',
    replace:
      '覆盖：对方的关注、分类书签、屏蔽主播、屏蔽词、观看记录与统计被本机整份替换，对方独有的条目会消失，无法撤销。',
  };
  let pushMode = 'merge';
  const modeHint = lan.querySelector('#lan-mode-hint');
  const modeGroup = segGroup({
    label: '推送形式',
    active: pushMode,
    items: [
      { value: 'merge', label: '合并' },
      { value: 'replace', label: '覆盖' },
    ],
    onPick: (value) => {
      pushMode = value;
      modeHint.textContent = MODE_HINTS[pushMode];
    },
  });
  lan.querySelector('.lan-mode').appendChild(modeGroup);
  modeHint.textContent = MODE_HINTS[pushMode];

  /// 本机的同步协议版本，取自 lanSyncStatus；旧版本没有这个字段时按 1 处理。
  let localProtocol = 1;
  /// 收到配置包时置位，避免 2 秒轮询在确认框上叠出第二个。
  let busy = false;
  /// 手动填地址连上的设备：广播发现不到它，但要能对它推送。
  let manualPeers = [];

  const renderPeers = (peers) => {
    // 手动填地址连上的设备不在广播列表里，单独补进来，否则连完看不到按钮。
    const merged = [...peers];
    for (const peer of manualPeers) {
      if (!merged.some((item) => item.address === peer.address && item.port === peer.port)) {
        merged.push(peer);
      }
    }
    if (!merged.length) {
      lanPeers.innerHTML = `<div class="lan-empty">正在搜索同一局域网内的设备…</div>`;
      return;
    }
    lanPeers.innerHTML = '';
    for (const peer of merged) {
      const row = document.createElement('div');
      row.className = 'lan-peer';
      // 协议号只在数据格式变到旧版读不了时递增；不一致就不给按钮，免得解析出错。
      const protocol = Number(peer.protocol) || 1;
      const compatible = protocol === localProtocol;
      row.innerHTML = `
        <div class="lan-peer-main">
          <div class="lan-peer-name">${escapeHtml(peer.name || '未知设备')}</div>
          <div class="lan-peer-desc">${escapeHtml(peer.platform || '')}${
            peer.version ? ` · ${escapeHtml(peer.version)}` : ''
          } · ${escapeHtml(`${peer.address}:${peer.port}`)}</div>
          ${
            compatible
              ? ''
              : `<div class="lan-peer-warn">同步协议不一致（对方 ${protocol} / 本机 ${localProtocol}），请把两台设备升级到同一版本</div>`
          }
        </div>
        <div class="lan-peer-actions">
          ${btn({ label: '推送配置', variant: 'primary', small: true, attrs: 'data-act="push"', disabled: !compatible })}
        </div>`;
      const peerLabel = peer.name || `${peer.address}:${peer.port}`;
      row.querySelector('[data-act="push"]').addEventListener('click', async () => {
        const outgoing = buildBundle();
        const replace = pushMode === 'replace';
        const ok = await confirmDialog({
          title: replace ? '覆盖对方的数据' : '合并到对方',
          text: `本机的${describeBundleContents(outgoing)}会推送给「${peerLabel}」。${
            replace
              ? '对方的关注、分类书签、屏蔽主播、屏蔽词、观看记录与统计会被整份替换，对方独有的条目会消失，无法撤销。'
              : '对方的关注、书签、屏蔽名单、关键词、观看记录与统计与本机取并集，两边独有的条目都保留。'
          }设置、外观与登录信息按本机覆盖。`,
          okLabel: replace ? '覆盖推送' : '合并推送',
          danger: replace,
        });
        if (!ok) return;
        paintNote(lanState, `正在推送给「${peerLabel}」…`, 'pending');
        try {
          const size = await api.lanSyncPush(
            peer.address,
            peer.port,
            peer.token,
            JSON.stringify({ ...outgoing, applyMode: pushMode })
          );
          setSetting('sync.lastSyncAt', Date.now());
          paintNote(lanState, `已推送，对端收到 ${formatBytes(size?.bytes)}`, 'success');
        } catch (error) {
          paintNote(lanState, `推送失败：${failureReason(error)}`, 'error');
        }
      });
      lanPeers.appendChild(row);
    }
  };

  // 本机地址要在「一个设备都没发现」时也显示——那正是对方需要手填地址的场景。
  const renderSelf = (status) => {
    if (!status?.running) {
      lanSelf.innerHTML = '';
      return;
    }
    const addresses = status.addresses?.length
      ? status.addresses.map((ip) => `${ip}:${status.http_port}`).join(' 或 ')
      : '（没拿到局域网地址）';
    lanSelf.innerHTML = `<div class="lan-self-line">${icon('wifi', 14)} 本机：${escapeHtml(
      status.device?.name || '未知设备'
    )} · ${escapeHtml(addresses)}</div>`;
  };

  const tick = async () => {
    if (!alive()) return;
    try {
      const status = await api.lanSyncStatus();
      if (!alive()) return;
      if (!status) {
        lanSelf.innerHTML = '';
        lanPeers.innerHTML = `<div class="lan-empty">浏览器预览模式没有局域网服务，请在应用内使用。</div>`;
        return;
      }
      if (!status.running) {
        lanPeers.innerHTML = `<div class="lan-empty">${
          status.error ? escapeHtml(status.error) : '同步服务未启动'
        }</div>`;
        lanSelf.innerHTML = '';
        return;
      }
      // 设备清单与自身地址每 2 秒刷新；本机数据只在推送时打包，不再周期性交给后端。
      localProtocol = Number(status.device?.protocol) || 1;
      const peers = (await api.lanSyncPeers()) || [];
      if (!alive()) return;
      renderSelf(status);
      renderPeers(peers);
      if (busy) return;
      const inbox = (await api.lanSyncInbox()) || [];
      if (!alive() || !inbox.length) return;
      busy = true;
      const item = inbox[inbox.length - 1];
      // 先解包：解析失败要在这里就露出来，别卡在 busy=true 上让轮询再也不继续。
      let incoming;
      try {
        incoming = JSON.parse(item.payload);
      } catch {
        busy = false;
        paintNote(lanState, '收到的配置包内容不是 JSON，已丢弃', 'error');
        return;
      }
      // 对端推送时选了哪种形式，包里的 applyMode 说了算；旧版本没有这个字段按合并处理。
      const mode = incoming.applyMode === 'replace' ? 'replace' : 'merge';
      const ok = await confirmDialog({
        title: mode === 'replace' ? '收到覆盖包' : '收到合并包',
        text: `「${item.from || item.address}」推来一份配置（${formatBytes(item.bytes)}）：${describeBundleContents(
          incoming
        )}。${
          mode === 'replace'
            ? '对方选择的是覆盖：本机的同类列表会被整份替换。'
            : '对方选择的是合并：同类列表取并集。'
        }设置、外观与登录信息按对方覆盖。`,
        okLabel: '应用',
        danger: true,
      });
      busy = false;
      if (!alive() || !ok) {
        if (alive()) paintNote(lanState, '已忽略这次收到的配置');
        return;
      }
      try {
        const summary = await applyImport(incoming, mode);
        if (!alive()) return;
        setSetting('sync.lastSyncAt', Date.now());
        paintNote(lanState, `已应用对端配置：${describeImport(summary)}，正在重新载入…`, 'success');
        setTimeout(() => location.reload(), 900);
      } catch (error) {
        paintNote(lanState, `应用失败：${failureReason(error)}`, 'error');
      }
    } catch (error) {
      if (!alive()) return;
      lanPeers.innerHTML = `<div class="lan-empty">${escapeHtml(failureReason(error))}</div>`;
    }
  };

  lan.querySelector('#lan-connect').addEventListener('click', async () => {
    const raw = lan.querySelector('#lan-address').value.trim();
    if (!raw) return;
    const [address, portText] = raw.replace(/^https?:\/\//, '').split(':');
    const port = Number(portText) || 23244;
    paintNote(lanState, `正在连接 ${address}:${port}…`, 'pending');
    try {
      const peer = await api.lanSyncProbe(address, port);
      if (!peer) throw new Error('浏览器演示模式没有局域网服务');
      if (!peer.token) throw new Error('对方版本过旧，没有配对令牌，请两边都升级');
      // 逐个累积：连着连过几台设备时，广播发现不到的那几台都要留在列表里。
      manualPeers = [
        ...manualPeers.filter((item) => item.address !== peer.address || item.port !== peer.port),
        peer,
      ];
      await tick();
      const protocol = Number(peer.protocol) || 1;
      paintNote(
        lanState,
        protocol === localProtocol
          ? `已找到「${peer.name || address}」，可以在它下面推送配置`
          : `「${peer.name || address}」的同步协议是 ${protocol}，本机是 ${localProtocol}，请把两台设备升级到同一版本`,
        protocol === localProtocol ? 'success' : 'error'
      );
    } catch (error) {
      paintNote(lanState, `连接失败：${failureReason(error)}`, 'error');
    }
  });

  // 启动服务（已在跑就只返回状态），然后开始轮询。离页即停服务与定时器。
  (async () => {
    // 已命名的设备先告诉后端，广播与「本机」那一行才会用这个名字。
    if (typedName) await api.lanSyncSetName(typedName).catch(() => {});
    await api.lanSyncStart().catch((error) => {
      if (alive()) paintNote(lanState, `局域网服务启动失败：${failureReason(error)}`, 'error');
    });
    if (!alive()) return;
    await tick();
    if (!alive()) return;
    if (!syncPollTimer) syncPollTimer = setInterval(tick, 2000);
  })();


  // ④ WebDAV 同步：整包上传/下载，不做字段级合并。
  const config = state.settings.sync.webdav;
  const sync = document.createElement('div');
  sync.className = 'tool-card';
  sync.innerHTML = `
    <h3>WebDAV 同步</h3>
    <p>把整份同步包（内容见本节末尾的清单）传到自己的 WebDAV（群晖、坚果云、Nextcloud 等），
       多台机器共用同一份数据；跨网络也能用。</p>
    <div class="sync-form">
      <label class="sync-field"><span>服务器地址</span>
        <input class="input" id="dav-url" placeholder="https://nas.local:5006/dav/starveil/" value="${escapeHtml(config.url)}" /></label>
      <label class="sync-field"><span>文件名</span>
        <input class="input" id="dav-path" placeholder="starveil-sync.json" value="${escapeHtml(config.path)}" /></label>
      <label class="sync-field"><span>用户名</span>
        <input class="input" id="dav-user" value="${escapeHtml(config.username)}" autocomplete="off" /></label>
      <label class="sync-field"><span>密码</span>
        <input class="input" id="dav-pass" type="password" value="${escapeHtml(config.password)}" autocomplete="off" /></label>
      <div class="sync-toggles">
        <div class="sync-toggle"><span>允许自签证书</span><button class="switch" id="dav-insecure" aria-checked="${config.insecureTls}"></button></div>
        <div class="sync-toggle"><span>启动时自动拉取远端</span><button class="switch" id="dav-autopull" aria-checked="${config.autoPull}"></button></div>
      </div>
    </div>
    <div class="tool-actions">
      ${btn({ label: '测试连接', icon: 'link', iconSize: 16, id: 'dav-test' })}
      ${btn({ label: '上传覆盖云端', variant: 'primary', icon: 'upload', iconSize: 16, id: 'dav-upload' })}
      ${btn({ label: '下载覆盖本机', icon: 'download', iconSize: 16, id: 'dav-download' })}
    </div>
    <div id="dav-state"></div>`;
  content.appendChild(sync);

  const davState = sync.querySelector('#dav-state');
  const readForm = () => {
    const next = {
      url: sync.querySelector('#dav-url').value.trim(),
      path: sync.querySelector('#dav-path').value.trim() || 'starveil-sync.json',
      username: sync.querySelector('#dav-user').value.trim(),
      password: sync.querySelector('#dav-pass').value,
      insecureTls: sync.querySelector('#dav-insecure').getAttribute('aria-checked') === 'true',
      autoPull: sync.querySelector('#dav-autopull').getAttribute('aria-checked') === 'true',
    };
    setSetting('sync.webdav', next);
    return next;
  };
  const target = () => webdavUrl(readForm());

  sync.querySelectorAll('.switch').forEach((button) => {
    button.addEventListener('click', () => {
      button.setAttribute('aria-checked', String(button.getAttribute('aria-checked') !== 'true'));
      readForm();
    });
  });
  for (const id of ['#dav-url', '#dav-path', '#dav-user', '#dav-pass']) {
    sync.querySelector(id).addEventListener('change', readForm);
  }

  sync.querySelector('#dav-test').addEventListener('click', async (event) => {
    const cfg = readForm();
    paintNote(davState, '正在连接服务器…', 'pending');
    try {
      const info = await withBusy(event.currentTarget, '连接中…', () =>
        api.webdavTest(target(), cfg.username, cfg.password, cfg.insecureTls)
      );
      // 浏览器演示模式下命令会返回 null，这里给一句明确的提示而不是 TypeError。
      if (!info) throw new Error('浏览器演示模式没有后端，WebDAV 只能在应用内使用');
      paintNote(
        davState,
        info.exists
          ? `连接正常，云端已有同步文件${info.modified ? `（${info.modified}）` : ''}`
          : '连接正常，云端还没有同步文件，可以直接上传',
        'success'
      );
    } catch (error) {
      paintNote(davState, `测试连接失败：${failureReason(error)}`, 'error');
    }
  });

  sync.querySelector('#dav-upload').addEventListener('click', async (event) => {
    const cfg = readForm();
    paintNote(davState, '正在上传…', 'pending');
    try {
      const bundle = buildBundle();
      await withBusy(event.currentTarget, '上传中…', () =>
        api.webdavUpload(target(), cfg.username, cfg.password, JSON.stringify(bundle, null, 2), cfg.insecureTls)
      );
      setSetting('sync.lastSyncAt', Date.now());
      paintNote(davState, '已上传，云端文件被本机数据覆盖', 'success');
    } catch (error) {
      paintNote(davState, `上传失败：${failureReason(error)}`, 'error');
    }
  });

  sync.querySelector('#dav-download').addEventListener('click', async (event) => {
    const cfg = readForm();
    // 先下载再确认，确认框列出包内实际内容。
    paintNote(davState, '正在读取云端文件…', 'pending');
    try {
      const payload = await withBusy(event.currentTarget, '读取中…', () =>
        api.webdavDownload(target(), cfg.username, cfg.password, cfg.insecureTls)
      );
      if (!payload) throw new Error('浏览器演示模式没有后端，WebDAV 只能在应用内使用');
      let incoming;
      try {
        incoming = JSON.parse(payload.content);
      } catch {
        paintNote(davState, '云端文件内容不是 JSON，可能被网盘改写成了网页', 'error');
        return;
      }
      const ok = await confirmDialog({
        title: '下载覆盖本机',
        text: `云端的${describeBundleContents(incoming)}会合并进本机：同名条目以对方为准，本机独有的保留（设置整段按对方覆盖）。`,
        okLabel: '覆盖',
        danger: true,
      });
      if (!ok) {
        paintNote(davState, '已取消，本机数据没有改动');
        return;
      }
      const summary = await applyImport(incoming);
      setSetting('sync.lastSyncAt', Date.now());
      paintNote(davState, `已从云端同步：${describeImport(summary)}，正在重新载入…`, 'success');
      setTimeout(() => location.reload(), 900);
    } catch (error) {
      paintNote(davState, `下载失败：${failureReason(error)}`, 'error');
    }
  });

  const tip = document.createElement('div');
  tip.className = 'pill-note';
  tip.style.marginTop = '14px';
  tip.innerHTML = `${icon('info', 16)}<div>账号密码以明文存在本机设置里，别在公用电脑上保存。
    冲突处理只有「整包覆盖」，不做字段级合并；自动拉取只在云端比本机新时才应用。</div>`;
  sync.appendChild(tip);

  const syncScope = document.createElement('div');
  syncScope.style.marginTop = '10px';
  syncScope.innerHTML = bundleScopeNote();
  sync.appendChild(syncScope);
}

/// 选一个 JSON 文件交给回调处理。
