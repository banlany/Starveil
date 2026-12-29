// 局域网同步：同一 Wi-Fi 下自动发现，通过本机 HTTP 服务收发（src-tauri/src/lan_sync.rs）。
import {
  appendSection,
  buttonHtml,
  buildBundle,
  bundleManifestNote,
  confirmDialog,
  describeBundleContents,
  describeImport,
  escapeHtml,
  formatBytes,
  icon,
  setSetting,
} from '../pages/settings/shared.js';
import { api } from '../data/api/index.js';
import { localDeviceId, localDeviceName, mergeDeviceNames } from '../data/device.js';
import { createSegGroup } from '../ui/controls/index.js';
import {
  applyImport,
  buildHistoryBundle,
  decodeBundle,
  encodeBundle,
} from './bundle/index.js';
import { failureReason, paintNote } from './notes.js';

// 页面级单例：进页启动、离页停掉。
let pollTimer = null;
// 重绘或离页时递增，作废仍在 await 中的启动与轮询流程。
let generation = 0;

function stopTimers() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/// 离开「数据同步」页：清定时器并停止局域网服务。
export function stopLanSync() {
  generation += 1;
  stopTimers();
  api.lanSyncStop().catch(() => {});
}

// 推送配置的落地方式：覆盖整份替换开关打开的类别，合并只覆盖单值类、合并多条类。
const MODE_HINTS = {
  replace:
    '覆盖：「同步内容」开关打开的类别整份覆盖对方，开关关闭的类别保持对方原样；登录信息按平台覆盖。',
  merge:
    '合并：开关打开的类别里，设置、外观、弹幕显示设置、登录信息等单值信息覆盖对方；关注、书签、屏蔽名单、屏蔽词、观看记录、观看统计与搜索历史等多条信息取并集或较新值；开关关闭的类别保持对方原样。登录信息按平台覆盖。',
};

const HISTORY_SCOPE = 'history';

/// 只含观看记录与设备表的规范包，用于双向合并时只落地历史。
function historyOnly(bundle) {
  return {
    version: 3,
    history: Array.isArray(bundle?.history) ? bundle.history : [],
    devices: bundle?.devices || {},
  };
}

export function paintLan(content) {
  // 重画前先清旧定时器，并作废上一轮尚未返回的请求。
  stopTimers();
  const serial = ++generation;
  const alive = () => serial === generation;

  const lan = document.createElement('div');
  lan.className = 'tool-card';
  lan.innerHTML = `
    <p>同一 Wi-Fi 下打开了本页的设备会自动互相发现。「推送配置」把本机的同步包单向推给所选设备；
       「同步观看记录」把两台设备的观看记录与观看统计双向合并。数据只在两台设备之间传输。</p>
    <div class="lan-mode">
      <span>推送配置</span>
    </div>
    <p class="lan-mode-hint" id="lan-mode-hint"></p>
    <div class="lan-self" id="lan-self"></div>
    <div class="lan-peers" id="lan-peers"></div>
    <div class="lan-manual">
      <input class="input" id="lan-address" placeholder="没找到？手动填对方地址，如 192.168.1.20:23244" />
      ${buttonHtml({ label: '连接', icon: 'link', iconSize: 16, id: 'lan-connect' })}
    </div>
    <div id="lan-state"></div>`;
  appendSection(content, '局域网同步', lan);
  const lanScope = document.createElement('div');
  lanScope.style.marginTop = '14px';
  lanScope.innerHTML = bundleManifestNote();
  lan.appendChild(lanScope);

  const lanSelf = lan.querySelector('#lan-self');
  const lanPeers = lan.querySelector('#lan-peers');
  const lanState = lan.querySelector('#lan-state');

  // 推送方式只在本次会话里记着。
  let pushMode = 'merge';
  const modeHint = lan.querySelector('#lan-mode-hint');
  const modeGroup = createSegGroup({
    label: '推送配置',
    active: pushMode,
    items: [
      { value: 'replace', label: '覆盖' },
      { value: 'merge', label: '合并' },
    ],
    onPick: (value) => {
      pushMode = value;
      modeHint.textContent = MODE_HINTS[pushMode];
    },
  });
  lan.querySelector('.lan-mode').appendChild(modeGroup);
  modeHint.textContent = MODE_HINTS[pushMode];

  /// 本机的同步协议版本，取自 lanSyncSnapshot。
  let localProtocol = 0;
  /// 一轮轮询尚未结束时跳过下一轮，避免慢请求与确认框叠出两份。
  let ticking = false;
  /// 观看记录互同步进行中，忽略重复点击。
  let historyBusy = false;
  /// 推送配置进行中，忽略重复点击。
  let pushBusy = false;
  /// 手动填地址连上的设备：广播发现不到它，但要能对它操作。
  let manualPeers = [];
  /// 列表内容的摘要：轮询结果没变就不重建节点，按钮焦点与悬停不闪。
  let peersDigest = '';
  let selfHtml = '';

  /// 发布本机观看记录包，供对端「同步观看记录」拉取；覆盖同步内容开关，该操作始终可用。
  const publishHistory = () =>
    api.lanSyncPublish(encodeBundle(buildHistoryBundle())).catch(() => {});

  const paintPeersNotice = (html) => {
    peersDigest = '';
    lanPeers.innerHTML = html;
  };

  const renderPeers = (peers) => {
    // 手动填地址连上的设备不在广播列表里，单独补进来，否则连完看不到按钮。
    const merged = [...peers];
    for (const peer of manualPeers) {
      if (!merged.some((item) => item.address === peer.address && item.port === peer.port)) {
        merged.push(peer);
      }
    }
    if (!merged.length) {
      if (peersDigest !== 'empty') {
        peersDigest = 'empty';
        lanPeers.innerHTML = `<div class="lan-empty">正在搜索同一局域网内的设备…</div>`;
      }
      return;
    }
    const digest = JSON.stringify([
      localProtocol,
      merged.map((peer) => [peer.address, peer.port, peer.name, peer.platform, peer.version, Number(peer.protocol) || 0]),
    ]);
    if (digest === peersDigest) return;
    peersDigest = digest;
    lanPeers.innerHTML = '';
    for (const peer of merged) {
      const row = document.createElement('div');
      row.className = 'lan-peer';
      // 协议号只在数据格式变到旧版读不了时递增；不一致就不给按钮，免得解析出错。
      const protocol = Number(peer.protocol) || 0;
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
          ${buttonHtml({ label: '推送配置', variant: 'primary', small: true, attrs: 'data-act="push"', disabled: !compatible })}
          ${buttonHtml({ label: '同步观看记录', small: true, attrs: 'data-act="history"', disabled: !compatible })}
        </div>`;
      const peerLabel = peer.name || `${peer.address}:${peer.port}`;
      row.querySelector('[data-act="history"]').addEventListener('click', async (event) => {
        if (historyBusy) return;
        historyBusy = true;
        const button = event.currentTarget;
        button.disabled = true;
        paintNote(lanState, `正在与「${peerLabel}」双向合并观看记录…`, 'pending');
        try {
          const stats = await api.lanSyncStats(peer.address, peer.port, peer.token, localDeviceId());
          if (!stats) throw new Error('浏览器演示模式没有局域网服务');
          if (stats.peer_device_id && stats.peer_device_name) {
            mergeDeviceNames({ [stats.peer_device_id]: stats.peer_device_name });
          }
          const raw = await api.lanSyncPull(peer.address, peer.port, peer.token);
          if (raw == null) throw new Error('浏览器演示模式没有局域网服务');
          if (!raw) throw new Error('对方还没有准备好数据，请让对方停留在「数据同步」页面');
          let remote;
          try {
            remote = decodeBundle(JSON.parse(raw));
          } catch {
            throw new Error('对方返回的同步包格式不正确');
          }
          await applyImport(historyOnly(remote), 'merge');
          const merged = buildHistoryBundle();
          const wire = encodeBundle(merged);
          await api.lanSyncPublish(wire).catch(() => {});
          await api.lanSyncPush(peer.address, peer.port, peer.token, wire, HISTORY_SCOPE);
          setSetting('sync.lastSyncAt', Date.now());
          if (!alive()) return;
          paintNote(
            lanState,
            `已与「${peerLabel}」双向合并观看记录与观看统计：本机现有 ${merged.history.length} 条记录、${Number(stats.rooms) || 0} 个主播统计`,
            'success'
          );
        } catch (error) {
          if (alive()) paintNote(lanState, `同步观看记录失败：${failureReason(error)}`, 'error');
        } finally {
          historyBusy = false;
          if (button?.isConnected) button.disabled = false;
        }
      });
      row.querySelector('[data-act="push"]').addEventListener('click', async () => {
        if (pushBusy) return;
        const replace = pushMode === 'replace';
        const outgoing = await buildBundle();
        const encoded = encodeBundle(outgoing);
        const localLabel = describeBundleContents(outgoing);
        const ok = await confirmDialog({
          title: replace ? '推送配置（覆盖）' : '推送配置（合并）',
          text: replace
            ? `本机的${localLabel}会推送给「${peerLabel}」。对方对应类别会被整份替换：本机「同步内容」开关已打开的类别覆盖对方，开关关闭的类别保持对方原样；登录信息按平台覆盖。无法撤销。`
            : `本机的${localLabel}会推送给「${peerLabel}」。本机「同步内容」开关已打开的类别里，设置、外观、弹幕显示设置、登录信息等单值信息覆盖对方；关注、书签、屏蔽名单、屏蔽词、观看记录、观看统计与搜索历史等多条信息取并集或较新值；开关关闭的类别保持对方原样。`,
          okLabel: replace ? '覆盖推送' : '合并推送',
          danger: replace,
        });
        if (!ok) return;
        pushBusy = true;
        paintNote(lanState, `正在推送给「${peerLabel}」…`, 'pending');
        try {
          const size = await api.lanSyncPush(peer.address, peer.port, peer.token, encoded, pushMode);
          setSetting('sync.lastSyncAt', Date.now());
          if (alive()) {
            paintNote(
              lanState,
              `已推送给「${peerLabel}」（压缩后 ${formatBytes(size?.bytes)}），等待对方确认应用`,
              'success'
            );
          }
        } catch (error) {
          if (alive()) paintNote(lanState, `推送失败：${failureReason(error)}`, 'error');
        } finally {
          pushBusy = false;
        }
      });
      lanPeers.appendChild(row);
    }
  };

  // 本机地址要在「一个设备都没发现」时也显示——那正是对方需要手填地址的场景。
  const renderSelf = (status) => {
    if (!status?.running) {
      selfHtml = '';
      lanSelf.innerHTML = '';
      return;
    }
    const addresses = status.addresses?.length
      ? status.addresses.map((ip) => `${ip}:${status.http_port}`).join(' 或 ')
      : '（没拿到局域网地址）';
    const html = `<div class="lan-self-line">${icon('wifi', 14)} 本机：${escapeHtml(
      status.device?.name || '未知设备'
    )} · ${escapeHtml(addresses)}</div>`;
    if (html === selfHtml) return;
    selfHtml = html;
    lanSelf.innerHTML = html;
  };

  const tick = async () => {
    if (!alive() || ticking) return;
    ticking = true;
    try {
      const snapshot = await api.lanSyncSnapshot();
      if (!alive()) return;
      const status = snapshot?.status;
      if (!status) {
        selfHtml = '';
        lanSelf.innerHTML = '';
        paintPeersNotice(`<div class="lan-empty">浏览器预览模式没有局域网服务，请在应用内使用。</div>`);
        return;
      }
      if (!status.running) {
        paintPeersNotice(`<div class="lan-empty">${
          status.error ? escapeHtml(status.error) : '同步服务未启动'
        }</div>`);
        selfHtml = '';
        lanSelf.innerHTML = '';
        return;
      }
      // 设备清单与自身地址每 2 秒刷新；本机数据在进页与同步时打包发布，不随轮询反复打包。
      localProtocol = Number(status.device?.protocol) || 0;
      // 对端统计互同步时传来的设备名补进本机设备表，统计页的设备筛选才显示名字。
      if (snapshot.devices) mergeDeviceNames(snapshot.devices);
      renderSelf(status);
      renderPeers(snapshot.peers || []);
      const inbox = snapshot.inbox || [];
      if (!inbox.length) return;
      const item = inbox[0];
      // 先解包：解析失败要在这里就露出来，别让这一轮停在异常上。
      let raw;
      try {
        raw = JSON.parse(item.payload);
      } catch {
        await api.lanSyncInbox().catch(() => {});
        paintNote(lanState, '收到的同步包内容不是 JSON，已丢弃', 'error');
        return;
      }
      const mode =
        raw?.applyMode === 'replace' ? 'replace' : raw?.applyMode === HISTORY_SCOPE ? HISTORY_SCOPE : 'merge';
      let incoming;
      try {
        incoming = decodeBundle(raw);
      } catch (error) {
        await api.lanSyncInbox().catch(() => {});
        paintNote(lanState, `收到的同步包无法解析：${failureReason(error)}`, 'error');
        return;
      }
      // 对方发起的「同步观看记录」回推：只合并观看记录，双向握手不需要再确认。
      if (mode === HISTORY_SCOPE) {
        await api.lanSyncInbox().catch(() => {});
        try {
          const summary = await applyImport(historyOnly(incoming), 'merge');
          await publishHistory();
          setSetting('sync.lastSyncAt', Date.now());
          if (!alive()) return;
          paintNote(
            lanState,
            `已合并「${item.from || item.address}」的观看记录：${describeImport(summary)}`,
            'success'
          );
        } catch (error) {
          if (alive()) paintNote(lanState, `合并观看记录失败：${failureReason(error)}`, 'error');
        }
        return;
      }
      const ok = await confirmDialog({
        title: mode === 'replace' ? '收到覆盖配置' : '收到合并配置',
        text: `「${item.from || item.address}」推来一份配置（压缩后 ${formatBytes(item.bytes)}）：${describeBundleContents(
          incoming
        )}。${
          mode === 'replace'
            ? '对方选择覆盖：包内类别整份替换本机，未包含的类别保持本机原样；登录信息按平台覆盖。'
            : '对方选择合并：包内单值信息覆盖本机，多条信息取并集或较新值，未包含的类别保持本机原样；登录信息按平台覆盖。'
        }`,
        okLabel: '应用',
        danger: mode === 'replace',
      });
      // 确认框开着时离开页面或重画：不取走收件箱，下次进来再提示。
      if (!alive()) return;
      // 用户给出决定后才取走这一条，排队中的其它包留到下一轮处理。
      await api.lanSyncInbox().catch(() => {});
      if (!ok) {
        paintNote(lanState, '已忽略这次收到的配置');
        return;
      }
      try {
        const summary = await applyImport(incoming, mode);
        if (!alive()) return;
        setSetting('sync.lastSyncAt', Date.now());
        paintNote(lanState, `已应用对端配置：${describeImport(summary)}，正在重新载入…`, 'success');
        setTimeout(() => {
          if (alive()) location.reload();
        }, 900);
      } catch (error) {
        paintNote(lanState, `应用失败：${failureReason(error)}`, 'error');
      }
    } catch (error) {
      if (!alive()) return;
      paintPeersNotice(`<div class="lan-empty">${escapeHtml(failureReason(error))}</div>`);
    } finally {
      ticking = false;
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
      if (!peer.token) throw new Error('对方缺少配对令牌，请两边都升级到同一版本');
      // 逐个累积：连着连过几台设备时，广播发现不到的那几台都要留在列表里。
      manualPeers = [
        ...manualPeers.filter((item) => item.address !== peer.address || item.port !== peer.port),
        peer,
      ];
      await tick();
      const protocol = Number(peer.protocol) || 0;
      paintNote(
        lanState,
        protocol === localProtocol
          ? `已找到「${peer.name || address}」，可以在它下面推送配置或同步观看记录`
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
    const deviceName = localDeviceName();
    if (deviceName) await api.lanSyncSetName(deviceName).catch(() => {});
    // 统计设备 id 先登记：别人推来统计时后端要在响应里带回它，对端才能标出设备名。
    await api.lanSyncSetStatsDevice(localDeviceId()).catch(() => {});
    await api.lanSyncStart().catch((error) => {
      if (alive()) paintNote(lanState, `局域网服务启动失败：${failureReason(error)}`, 'error');
    });
    if (!alive()) return;
    // 先把本机观看记录发布出去，对端点「同步观看记录」时就能直接拉取。
    await publishHistory();
    if (!alive()) return;
    await tick();
    if (!alive()) return;
    pollTimer = setInterval(tick, 2000);
  })();
}
