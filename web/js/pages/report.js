// 观看报告页：年度 / 月度共用一页，期间切换只在页内换内容。
import { api } from '../data/api/index.js';
import { createEmptyState, createSpinner, escapeHtml } from '../ui/components/index.js';
import {
  isReportPeriod,
  latestReports,
  reportChoices,
  reportPeriodLabel,
  reportTitle,
} from '../report/period.js';
import { markReportRead } from '../report/notices.js';
import { renderReport } from '../report/render.js';

export function renderReportPage(ctx, params = {}) {
  const page = document.createElement('section');
  page.className = 'report-page';
  page.innerHTML = '<div class="report-body" id="report-body"></div>';
  const body = page.querySelector('#report-body');
  let disposed = false;
  let seq = 0;
  let period = isReportPeriod(params.period) ? params.period : '';
  let periods = { months: [], years: [] };

  function paintPeriods(choices, active) {
    if (!choices.length) return null;
    const bar = document.createElement('div');
    bar.className = 'report-periods';
    bar.setAttribute('role', 'tablist');
    bar.innerHTML = choices
      .map(
        (item) => `<button type="button" class="report-period-chip${item === active ? ' is-active' : ''}" data-period="${escapeHtml(item)}" role="tab" aria-selected="${item === active}">${escapeHtml(reportPeriodLabel(item))}</button>`,
      )
      .join('');
    for (const button of bar.querySelectorAll('.report-period-chip')) {
      button.addEventListener('click', () => {
        const next = button.dataset.period;
        if (!next || next === period) return;
        void load(next);
      });
    }
    return bar;
  }

  function updateHeader() {
    const title = page.querySelector('.subpage-header h1');
    if (title && period) title.textContent = reportTitle(period);
  }

  async function load(nextPeriod) {
    const current = ++seq;
    period = nextPeriod || period;
    body.replaceChildren(createSpinner('正在整理观看报告…'));
    try {
      const [report, fetched] = await Promise.all([
        api.reportLoad(period),
        api.reportPeriods().catch(() => null),
      ]);
      if (disposed || current !== seq) return;
      if (fetched) periods = fetched;
      if (!period) {
        const latest = latestReports(periods);
        period = latest.year || latest.month || '';
      }
      if (!report || !period) {
        body.replaceChildren(
          createEmptyState({
            iconName: 'timer',
            title: '还没有观看数据',
            text: '多去几个直播间看看，之后这里会生成年度与月度观看报告。',
            actionLabel: '去首页看看',
            onAction: () => ctx.go('home'),
          }),
        );
        return;
      }
      markReportRead(period);
      updateHeader();
      const fragment = document.createDocumentFragment();
      const choices = reportChoices(periods);
      // 当前期间不在有数据列表时（比如手动传参）也加入切换条。
      if (period && !choices.includes(period)) choices.unshift(period);
      const switcher = paintPeriods(choices, period);
      if (switcher && choices.length > 1) fragment.appendChild(switcher);
      const content = document.createElement('div');
      content.className = 'report-content';
      fragment.appendChild(content);
      body.replaceChildren(fragment);
      renderReport(content, report);
    } catch (error) {
      if (disposed || current !== seq) return;
      body.replaceChildren(
        createEmptyState({
          iconName: 'timer',
          title: '报告加载失败',
          text: String(error?.message || error),
          actionLabel: '重新加载',
          onAction: () => void load(period),
        }),
      );
    }
  }

  document.getElementById('view').appendChild(page);

  // 期间一进来就定下来，标题才能和内容一致；未指定时取当前可看的最新一期。
  async function boot() {
    if (!period) {
      try {
        periods = (await api.reportPeriods()) || periods;
      } catch {
        periods = { months: [], years: [] };
      }
      if (disposed) return;
      const latest = latestReports(periods);
      period = latest.year || latest.month || '';
    }
    await load(period);
  }
  updateHeader();
  void boot();

  return {
    header: { title: period ? reportTitle(period) : '观看报告' },
    cleanup: () => {
      disposed = true;
      seq += 1;
    },
  };
}
