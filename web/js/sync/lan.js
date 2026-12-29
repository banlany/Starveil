// 局域网同步：同一 Wi-Fi 下自动发现，通过本机 HTTP 服务推送（src-tauri/src/lan_sync.rs）。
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
import { applyImport } from './bundle/index.js';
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

// 同步形式：合并双向取并集，覆盖单向整份替换对方那份。
const MODE_HINTS = {
  merge:
    '合并（双向）：先拉取对方的同步包与本机合并，再把合并结果推给对端确认应用；关注、分类书签、屏蔽主播、屏蔽词、观看记录、搜索历史与观看统计两边独有的都保留，设置、外观与登录信息按对方覆盖。',
  replace:
    '覆盖（单向）：本机的关注、分类书签、屏蔽主播、屏蔽词、观看记录与统计整份替换对方，对方独有的条目会消失，无法撤销。',
};

export function paintLan(content) {
  // 重画前先清旧定时器，并作废上一轮尚未返回的请求。
  stopTimers();
  const serial = ++generation;
  const alive = () => serial === generation;

  const lan = document.createElement('div');
  lan.className = 'tool-card';
  lan.innerHTML = `
    <p>同一 Wi-Fi 下打开了本页的设备会自动互相发现。可以选择与对方双向合并配置，或把本机整份覆盖给对方，
       也可以只同步观看统计：两台设备的统计互相合并（同一主播、同一天、同一设备取较大值），不改动关注、设置与登录信息。
       数据只在两台设备之间传输。</p>
    <div class="lan-mode">
      <span>同步形式</span>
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

  // 同步形式只在本次会话里记着。
  let pushMode = 'merge';
  const modeHint = lan.querySelector('#lan-mode-hint');
  const modeGroup = createSegGroup({
    label: '同步形式',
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

  /// 本机的同步协议版本，取自 lanSyncSnapshot。
  let localProtocol = 0;
  /// 一轮轮询尚未结束时跳过下一轮，避免慢请求与确认框叠出两份。
  let ticking = false;
  /// 观看统计互同步进行中，忽略重复点击。
  let statsBusy = false;
  /// 配置同步进行中，忽略重复点击。
  let syncBusy = false;
  /// 手动填地址连上的设备：广播发现不到它，但要能对它推送。
  let manualPeers = [];
  /// 列表内容的摘要：轮询结果没变就不重建节点，按钮焦点与悬停不闪。
  let peersDigest = '';
  let selfHtml = '';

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
          ${buttonHtml({ label: '同步配置', variant: 'primary', small: true, attrs: 'data-act="push"', disabled: !compatible })}
          ${buttonHtml({ label: '同步观看统计', small: true, attrs: 'data-act="stats"', disabled: !compatible })}
        </div>`;
      const peerLabel = peer.name || `${peer.address}:${peer.port}`;
      row.querySelector('[data-act="stats"]').addEventListener('click', async (event) => {
        if (statsBusy) return;
        statsBusy = true;
        const button = event.currentTarget;
        button.disabled = true;
        paintNote(lanState, `正在与「${peerLabel}」互相合并观看统计…`, 'pending');
        try {
          const result = await api.lanSyncStats(peer.address, peer.port, peer.token, localDeviceId());
          if (!result) throw new Error('浏览器演示模式没有局域网服务');
          if (!alive()) return;
          if (result.peer_device_id && result.peer_device_name) {
            mergeDeviceNames({ [result.peer_device_id]: result.peer_device_name });
          }
          setSetting('sync.lastSyncAt', Date.now());
          paintNote(
            lanState,
            `已与「${peerLabel}」互相合并观看统计：本机现有 ${Number(result.rooms) || 0} 个主播的记录`,
            'success'
          );
        } catch (error) {
          if (alive()) paintNote(lanState, `同步观看统计失败：${failureReason(error)}`, 'error');
        } finally {
          statsBusy = false;
          if (button?.isConnected) button.disabled = false;
        }
      });
      row.querySelector('[data-act="push"]').addEventListener('click', async () => {
        if (syncBusy) return;
        const replace = pushMode === 'replace';
        const outgoing = await buildBundle();
        const localLabel = describeBundleContents(outgoing);
        const ok = await confirmDialog({
          title: replace ? '覆盖对方的数据' : '与对方双向合并',
          text: replace
            ? `本机的${localLabel}会推送给「${peerLabel}」。对方的关注、分类书签、屏蔽主播、屏蔽词、观看记录与统计会被整份替换，对方独有的条目会消失，无法撤销。设置、外观与登录信息按本机覆盖。`
            : `本机的${localLabel}会与「${peerLabel}」互相合并：先拉取对方的同步包合并进本机，再把合并结果推给对方确认应用。关注、书签、屏蔽名单、关键词、观看记录与统计两边独有的都保留；设置、外观与登录信息按对方覆盖。`,
          okLabel: replace ? '覆盖推送' : '开始合并',
          danger: replace,
        });
        if (!ok) return;
        syncBusy = true;
        paintNote(lanState, replace ? `正在推送给「${peerLabel}」…` : `正在与「${peerLabel}」互相合并…`, 'pending');
        try {
          if (replace) {
            // 覆盖是单向的：直接把本机整包推给对端整份替换。
            const size = await api.lanSyncPush(peer.address, peer.port, peer.token, outgoing, 'replace');
            setSetting('sync.lastSyncAt', Date.now());
            if (alive()) paintNote(lanState, `已推送，对端收到 ${formatBytes(size?.bytes)}`, 'success');
            return;
          }
          // 合并是双向的：发布本机包供对端拉取，拉取对方的包合并进本机，再把合并结果推回对方确认。
          await api.lanSyncPublish(JSON.stringify(outgoing));
          const raw = await api.lanSyncPull(peer.address, peer.port, peer.token);
          if (raw == null) throw new Error('浏览器演示模式没有局域网服务');
          if (!raw) throw new Error('对方还没有准备好数据，请让对方停留在「数据同步」页面');
          let incoming;
          try {
            incoming = JSON.parse(raw);
          } catch {
            throw new Error('对方返回的同步包不是 JSON');
          }
          await applyImport(incoming, 'merge');
          const merged = await buildBundle();
          await api.lanSyncPublish(JSON.stringify(merged));
          const size = await api.lanSyncPush(peer.address, peer.port, peer.token, merged, 'merge');
          setSetting('sync.lastSyncAt', Date.now());
          if (!alive()) return;
          paintNote(
            lanState,
            `已与「${peerLabel}」合并，合并结果已推送给对方（${formatBytes(size?.bytes)}），等待对方确认；正在重新载入…`,
            'success'
          );
          setTimeout(() => {
            if (alive()) location.reload();
          }, 900);
        } catch (error) {
          if (alive()) paintNote(lanState, `${replace ? '推送' : '同步'}失败：${failureReason(error)}`, 'error');
        } finally {
          syncBusy = false;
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
      // 设备清单与自身地址每 2 秒刷新；本机数据在进入本页与同步时打包发布，不随轮询反复打包。
      localProtocol = Number(status.device?.protocol) || 0;
      // 对端统计互同步时传来的设备名补进本机设备表，统计页的设备筛选才显示名字。
      if (snapshot.devices) mergeDeviceNames(snapshot.devices);
      renderSelf(status);
      renderPeers(snapshot.peers || []);
      const inbox = snapshot.inbox || [];
      if (!inbox.length) return;
      const item = inbox[inbox.length - 1];
      // 先解包：解析失败要在这里就露出来，别让这一轮停在异常上。
      let incoming;
      try {
        incoming = JSON.parse(item.payload);
      } catch {
        await api.lanSyncInbox().catch(() => {});
        paintNote(lanState, '收到的配置包内容不是 JSON，已丢弃', 'error');
        return;
      }
      // 对端推送时选了哪种形式，包里的 applyMode 说了算。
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
      // 确认框开着时离开页面或重画：不取走收件箱，下次进来再提示。
      if (!alive()) return;
      // 用户给出决定后才取走，离页或刷新不会把收到的配置丢掉。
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
          ? `已找到「${peer.name || address}」，可以在它下面同步配置`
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
    // 先把本机当前数据发布出去，对端点「同步配置」时就能直接拉取。
    await api.lanSyncPublish(JSON.stringify(await buildBundle())).catch(() => {});
    if (!alive()) return;
    await tick();
    if (!alive()) return;
    pollTimer = setInterval(tick, 2000);
  })();
}
