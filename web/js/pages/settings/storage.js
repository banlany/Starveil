// 设置分区：storage（本机数据库占用与按日期清理旧数据）
import {
  api,
  createSection,
  dayKey,
  escapeHtml,
  formatBytes,
  formatCount,
  openModal,
  reloadHistory,
  showToast,
} from './shared.js';

/// 默认截止日期：一年前的今天。
function defaultCutoff() {
  const now = new Date();
  return dayKey(new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()).getTime());
}

function totalDelete(deleteCounts = {}) {
  return ['history', 'daily', 'hourly', 'area_daily', 'sessions', 'rooms', 'areas'].reduce(
    (sum, key) => sum + (Number(deleteCounts[key]) || 0),
    0
  );
}

/// 二次确认：列出将删除的条数、预计释放空间与同步合并回来的说明。
function confirmCleanup(cutoff, plan) {
  const counts = plan.delete || {};
  const lines = [
    ['观看记录', counts.history],
    ['日统计', counts.daily],
    ['小时统计', counts.hourly],
    ['分区日统计', counts.area_daily],
    ['观看会话', counts.sessions],
  ]
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `${label} ${formatCount(count)} 条`);
  const parts = [];
  if (lines.length) parts.push(`将删除：${lines.join('、')}。`);
  if (counts.rooms) parts.push(`同时移除 ${formatCount(counts.rooms)} 位主播的统计。`);
  if (counts.areas) parts.push(`移除 ${formatCount(counts.areas)} 个分区的统计。`);
  if (plan.freed_bytes > 0) parts.push(`预计释放 ${formatBytes(plan.freed_bytes)}。`);

  const body = document.createElement('div');
  body.className = 'storage-confirm';
  const paragraphs = [
    `${cutoff} 之前的数据会被删除。`,
    parts.join(''),
    '清理只作用于本机；开启同步后，云端或其他设备仍保留的旧数据会在下次同步时合并回来。',
  ].filter(Boolean);
  body.innerHTML = paragraphs.map((text) => `<p class="modal-text">${escapeHtml(text)}</p>`).join('');

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal({
      title: '清理旧数据',
      width: 440,
      body,
      actions: [
        { label: '取消', kind: 'ghost nav', onClick: () => finish(false) },
        { label: '清理', kind: 'danger', onClick: () => finish(true) },
      ],
      onClose: () => finish(false),
    });
  });
}

export function paintStorage(content) {
  const box = document.createElement('div');
  box.className = 'storage-page';
  content.replaceChildren(box);
  let cutoff = defaultCutoff();
  let usage = null;
  let busy = false;

  function paintUsage() {
    const section = createSection(
      box,
      '本机数据库',
      usage ? formatBytes((usage.db_bytes || 0) + (usage.wal_bytes || 0)) : ''
    );
    const card = document.createElement('div');
    card.className = 'section-card';
    const total = (usage?.db_bytes || 0) + (usage?.wal_bytes || 0);
    const cells = [
      {
        label: '占用空间',
        value: usage ? formatBytes(total) : '—',
        small: usage
          ? `数据库 ${formatBytes(usage.db_bytes || 0)} · WAL ${formatBytes(usage.wal_bytes || 0)}`
          : '无法读取',
      },
      {
        label: '观看记录',
        value: usage ? `${formatCount(usage.history_count || 0)} 条` : '—',
        small: '每个直播间保留最近一条',
      },
      {
        label: '统计起始',
        value: usage?.first_day || '—',
        small: '最早有观看的日期',
      },
      {
        label: '统计截止',
        value: usage?.last_day || '—',
        small: '最近有观看的日期',
      },
    ];
    card.innerHTML = `<div class="stat-grid">${cells
      .map(
        (cell) =>
          `<div class="stat-cell storage-cell"><span>${escapeHtml(cell.label)}</span><strong>${escapeHtml(cell.value)}</strong><small>${escapeHtml(cell.small)}</small></div>`
      )
      .join('')}</div>`;
    section.appendChild(card);
  }

  function paintCleanup() {
    const section = createSection(box, '清理旧数据');
    const card = document.createElement('div');
    card.className = 'section-card storage-cleanup';
    card.innerHTML = `
      <p class="storage-desc">删除截止日期之前的观看记录与统计数据，当天及之后的保留；没有剩余明细的主播与分区一并移除。</p>
      <div class="storage-form">
        <label class="storage-field">
          <span>截止日期</span>
          <input class="input storage-date" type="date" max="${dayKey()}" value="${escapeHtml(cutoff)}" />
        </label>
        <button type="button" class="btn danger small storage-run">清理此日期之前的数据</button>
      </div>
      <p class="storage-note">清理只作用于本机；开启同步后，云端或其他设备仍保留的旧数据会在下次同步时合并回来。清空全部请前往「观看记录」页。</p>`;

    const input = card.querySelector('.storage-date');
    const button = card.querySelector('.storage-run');
    input.addEventListener('change', () => {
      if (input.value) cutoff = input.value;
    });
    button.addEventListener('click', async () => {
      if (busy) return;
      const value = input.value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        showToast('请选择截止日期', 'error');
        return;
      }
      cutoff = value;
      busy = true;
      button.disabled = true;
      try {
        const plan = await api.cleanupOldData(cutoff, true);
        if (!plan) {
          showToast('当前环境不支持清理本机数据', 'error');
          return;
        }
        if (!totalDelete(plan.delete)) {
          showToast('该日期之前没有可清理的数据');
          return;
        }
        if (!(await confirmCleanup(cutoff, plan))) return;
        const result = await api.cleanupOldData(cutoff, false);
        if (!result) {
          showToast('清理失败', 'error');
          return;
        }
        await reloadHistory();
        showToast(`已清理旧数据，释放 ${formatBytes(result.freed_bytes)}`, 'success');
        await load();
      } catch (error) {
        showToast(String(error?.message || error || '清理失败'), 'error');
      } finally {
        busy = false;
        if (button.isConnected) button.disabled = false;
      }
    });
    section.appendChild(card);
  }

  function draw() {
    box.replaceChildren();
    paintUsage();
    paintCleanup();
  }

  async function load() {
    draw();
    try {
      usage = await api.dataUsage();
    } catch {
      usage = null;
    }
    if (!content.isConnected) return;
    draw();
  }

  void load();
}
