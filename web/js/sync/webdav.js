// WebDAV 同步：与云端的同步包互相合并（字段级合并规则见 bundle/unpack.js）。
import {
  appendSection,
  buttonHtml,
  buildBundle,
  bundleManifestNote,
  confirmDialog,
  describeBundleContents,
  describeImport,
  escapeHtml,
  icon,
  setSetting,
  state,
  createSwitchRow,
  webdavUrl,
} from '../pages/settings/shared.js';
import { api } from '../data/api/index.js';
import { applyImport, decodeBundle, encodeBundle } from './bundle/index.js';
import { failureReason, paintNote, withBusy } from './notes.js';

export function paintWebdav(content) {
  const config = state.settings.sync.webdav;
  const sync = document.createElement('div');
  sync.className = 'tool-card';
  sync.innerHTML = `
    <p>把整份同步包（v3 紧凑格式，gzip 压缩；内容见本节末尾的清单）传到自己的 WebDAV（群晖、坚果云、Nextcloud 等），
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
      <div class="sync-toggles" id="dav-toggles"></div>
    </div>
    <div class="tool-actions">
      ${buttonHtml({ label: '测试连接', icon: 'link', iconSize: 16, id: 'dav-test' })}
      ${buttonHtml({ label: '合并并上传', variant: 'primary', icon: 'upload', iconSize: 16, id: 'dav-upload' })}
      ${buttonHtml({ label: '下载并合并', icon: 'download', iconSize: 16, id: 'dav-download' })}
    </div>
    <div id="dav-state"></div>`;
  appendSection(content, 'WebDAV 同步', sync);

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

  const davToggles = sync.querySelector('#dav-toggles');
  for (const [id, label, key] of [
    ['dav-insecure', '允许自签证书', 'insecureTls'],
    ['dav-autopull', '启动时自动拉取远端', 'autoPull'],
  ]) {
    davToggles.appendChild(
      createSwitchRow({ id, title: label, checked: Boolean(config[key]), onToggle: () => readForm() })
    );
  }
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
    const button = event.currentTarget;
    let merged = false;
    try {
      // 先读云端文件：存在就先合并进本机，再把合并结果写回云端；不存在则直接上传本机。
      paintNote(davState, '正在读取云端文件…', 'pending');
      let remote = null;
      try {
        const payload = await withBusy(button, '读取中…', () =>
          api.webdavDownload(target(), cfg.username, cfg.password, cfg.insecureTls)
        );
        if (!payload) throw new Error('浏览器演示模式没有后端，WebDAV 只能在应用内使用');
        try {
          remote = decodeBundle(JSON.parse(payload.content));
        } catch (error) {
          if (/Unexpected token|not valid JSON/i.test(String(error?.message || ''))) {
            throw new Error('云端文件内容不是 JSON，可能被网盘改写成了网页');
          }
          throw error;
        }
      } catch (error) {
        // 云端还没有同步文件（404）不算失败，跳过合并直接上传。
        if (!failureReason(error).includes('路径不存在')) throw error;
      }
      if (remote) {
        const ok = await confirmDialog({
          title: '合并并上传到云端',
          text: `云端已有${describeBundleContents(remote)}。会先把云端数据合并进本机，再把合并结果上传覆盖云端：关注、书签、观看记录与统计两边独有的都保留；设置、外观与登录信息按云端覆盖。`,
          okLabel: '合并并上传',
        });
        if (!ok) {
          paintNote(davState, '已取消，本机与云端都没有改动');
          return;
        }
        paintNote(davState, '正在合并云端数据…', 'pending');
        await applyImport(remote, 'merge');
        merged = true;
      }
      paintNote(davState, '正在上传…', 'pending');
      const content = encodeBundle(await buildBundle());
      await withBusy(button, '上传中…', () =>
        api.webdavUpload(target(), cfg.username, cfg.password, content, cfg.insecureTls)
      );
      setSetting('sync.lastSyncAt', Date.now());
      if (remote) {
        paintNote(davState, '已合并云端与本机数据并上传，正在重新载入…', 'success');
        setTimeout(() => location.reload(), 900);
      } else {
        paintNote(davState, '云端还没有同步文件，已上传本机数据', 'success');
      }
    } catch (error) {
      paintNote(davState, `上传失败：${failureReason(error)}`, 'error');
      // 云端数据已经合并进本机，上传失败也要重载页面让界面跟上。
      if (merged) setTimeout(() => location.reload(), 1500);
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
        incoming = decodeBundle(JSON.parse(payload.content));
      } catch (error) {
        const reason = /Unexpected token|not valid JSON/i.test(String(error?.message || ''))
          ? '云端文件内容不是 JSON，可能被网盘改写成了网页'
          : failureReason(error);
        paintNote(davState, reason, 'error');
        return;
      }
      const ok = await confirmDialog({
        title: '下载并合并到本机',
        text: `云端的${describeBundleContents(incoming)}会合并进本机：关注、书签、观看记录与统计取并集或较新值，本机独有的保留；设置、外观与登录信息按云端覆盖。本机的改动不会上传到云端。`,
        okLabel: '合并',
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
  tip.innerHTML = `${icon('info', 16)}<div>账号密码以明文存在本机设置里，别在公用电脑上保存。云端文件是 gzip 压缩的 v3 同步包，旧版 v2 明文包仍可读取。
    「合并并上传」先读云端与本机合并，再把合并结果写回云端；「下载并合并」只合并进本机，不回传。
    启动时自动拉取只在云端比本机新时才合并，同样不会回传。</div>`;
  sync.appendChild(tip);

  const syncScope = document.createElement('div');
  syncScope.style.marginTop = '10px';
  syncScope.innerHTML = bundleManifestNote();
  sync.appendChild(syncScope);
}
