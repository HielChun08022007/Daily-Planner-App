import { EXPENSE_CATEGORIES } from '../../shared/constants.js';
import {
  addDays,
  formatViMonth,
  formatViShortDate,
  getIsoWeekday,
  getMonthStr,
  isValidDateStr,
  toDateStr,
} from '../../shared/date-utils.js';
import { createCloseGuard, readFields } from '../../shared/close-guard.js';
import { clamp, escapeHtml, formatVnd, parseVndInput } from '../../shared/format-utils.js';
import {
  CATEGORY_COLOR_CHOICES,
  CATEGORY_ICON_CHOICES,
  getCategoryMeta,
  INCOME_ONLY_CATEGORIES,
  listCategories,
  setSavedCategories,
  visibleCategoryNames,
} from './expense-categories.js';
import {
  addExpense,
  buildMonthCalendar,
  computeExpenseSummary,
  computeReportSummary,
  deleteCategory,
  deleteExpense,
  EXPENSE_TYPE_CATEGORIES,
  getBudget,
  INCOME_TYPE_CATEGORIES,
  listExpenses,
  restoreExpense,
  saveBudget,
  saveCategory,
  setCategoryHidden,
  updateExpense,
} from './expenses.service.js';

const UNDO_MS = 6000;
const DAY_CHECK_MS = 60000;
const RECENT_COUNT = 6;
// Drawing thousands of rows on every keystroke would make typing lag
const SEARCH_LIMIT = 200;
const AMOUNT_PRESETS = [25000, 35000, 50000, 100000];
// Native date/month inputs report years like 0202 while the year is still being typed
const MIN_YEAR = '1900';

const TYPE_LABELS = { expense: 'Chi tiêu', income: 'Thu nhập' };
const AMOUNT_LABELS = { expense: 'Tiền chi', income: 'Tiền thu' };

// Outlives the page itself, so a half-typed transaction is still there after visiting another page
let entryDraft = null;

export function hasDraft() {
  return Boolean(entryDraft?.amount || entryDraft?.note.trim());
}

function uiIcon(shapes, size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes}</svg>`;
}

const ICONS = {
  pencil: uiIcon('<path d="M4 20l1-4.5L16.5 4a2 2 0 0 1 2.8 0l.7.7a2 2 0 0 1 0 2.8L8.5 19z"/><path d="M14.5 6l3.5 3.5"/>'),
  calendar: uiIcon('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01"/>'),
  chart: uiIcon('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/><path d="M12 3v5.5M20 16l-5-2.3"/>'),
  wallet: uiIcon('<path d="M18 8V4H5.5a2 2 0 0 0 0 4H20v12H5a2 2 0 0 1-2-2V6"/><path d="M20 12h-4a2 2 0 0 0 0 4h4"/>'),
  sliders: uiIcon('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>', 16),
  search: uiIcon('<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>', 16),
  prev: uiIcon('<path d="m15 5-7 7 7 7"/>'),
  next: uiIcon('<path d="m9 5 7 7-7 7"/>'),
};

const TABS = [
  { key: 'entry', label: 'Nhập vào', icon: ICONS.pencil },
  { key: 'calendar', label: 'Lịch', icon: ICONS.calendar },
  { key: 'report', label: 'Báo cáo', icon: ICONS.chart },
  { key: 'budget', label: 'Ngân sách', icon: ICONS.wallet },
];

/* ---------- Formatting helpers ---------- */

function formatNumber(n) {
  return n.toLocaleString('vi-VN');
}

function formatPct(pctExact) {
  return pctExact.toFixed(1).replace('.', ',');
}

function weekdayLabel(isoWeekday) {
  return isoWeekday === 7 ? 'CN' : `Th ${isoWeekday + 1}`;
}

function formatFullDate(dateStr) {
  return `${formatViShortDate(dateStr)}/${dateStr.slice(0, 4)} (${weekdayLabel(getIsoWeekday(dateStr))})`;
}

function monthLabel(monthStr) {
  return computeReportSummary([], { scope: 'month', monthStr }).periodLabel;
}

function shiftMonth(monthStr, delta) {
  const [year, month] = monthStr.split('-').map(Number);
  const next = getMonthStr(new Date(year, month - 1 + delta, 1));
  return next >= MIN_YEAR ? next : monthStr;
}

function searchKey(text) {
  return String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd').trim();
}

/**
 * Regroups the leading digits as 1.234.567, keeping the caret next to the same digit. What follows them
 * ("k", "tr2", decimals) stays as typed. `before` is the text before this edit.
 */
function formatAmountField(el, { inputType, data }, before) {
  const raw = el.value;
  const isPaste = inputType === 'insertFromPaste';
  const head = isPaste ? raw : /^[\d.]*/.exec(raw)[0];
  // "50.000" without its first digit waits for the right one: "0.000" must not become "0"
  if (/^delete/.test(inputType) && /^\.?0/.test(raw)) return;
  // The dot in "1.250tr" can only be a decimal
  if (!isPaste && /^\s*t/i.test(raw.slice(head.length))) return;
  let number = null;
  if (isPaste) {
    number = parseVndInput(raw);
  } else {
    // A dot the user typed may be a decimal ("1.5tr"): dots move only if they grouped the number before this edit
    const wasGrouped = /^(?:\d*|[1-9]\d{0,2}(?:\.\d{3})+)(?![\d.])/.test(before);
    const onlyDigitsChanged = /^delete/.test(inputType) || /^\d+$/.test(data);
    const digits = head.replaceAll('.', '');
    if (digits && digits.length <= 15 && (digits === head || (wasGrouped && onlyDigitsChanged))) number = Number(digits);
  }
  if (number === null) return;
  const formatted = formatNumber(number);
  if (formatted === head) return;

  const rawCaret = el.selectionStart ?? raw.length;
  const digitsAfterCaret = raw.slice(rawCaret, head.length).replace(/\D/g, '').length;
  let caret = formatted.length;
  for (let seen = 0; caret > 0 && seen < digitsAfterCaret; caret--) {
    if (formatted[caret - 1] !== '.') seen++;
  }
  // Before the separator, otherwise Backspace would only keep removing the dot
  if (formatted[caret - 1] === '.') caret--;
  caret += Math.max(0, rawCaret - head.length);
  el.value = formatted + raw.slice(head.length);
  el.setSelectionRange(caret, caret);
}

/** Budget fields may stay empty (or 0) for "no limit"; null means the text is not an amount. */
function parseLimitInput(raw) {
  return /^0*$/.test(raw.trim()) ? 0 : parseVndInput(raw);
}

/* ---------- HTML building blocks ---------- */

function limitInputHtml(attrs, limit) {
  return `<input class="input tabular-nums" ${attrs} type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="0" value="${limit > 0 ? escapeHtml(formatNumber(limit)) : ''}" />`;
}

function categoryIconHtml(category, type) {
  const meta = getCategoryMeta(category, type);
  return `<span class="exp-cat-icon" style="color:${escapeHtml(meta.color)}">${meta.iconSvg}</span>`;
}

function segmentedHtml(options, active, attr, label) {
  return `
    <div class="exp-segments" role="group" aria-label="${escapeHtml(label)}">
      ${options
        .map(([value, text]) => `<button type="button" class="exp-segment ${value === active ? 'active' : ''}" ${attr}="${value}" aria-pressed="${value === active}">${escapeHtml(text)}</button>`)
        .join('')}
    </div>
  `;
}

function periodNavHtml(label, monthStr, step = 1) {
  const picker = step === 1
    ? `${ICONS.calendar}<input class="input exp-month-input exp-native-picker" type="month" max="9999-12" value="${escapeHtml(monthStr)}" aria-label="Chọn tháng" id="exp-month-picker" />`
    : '';
  const unit = step === 1 ? 'Tháng' : 'Năm';
  return `
    <div class="exp-period-nav">
      <button type="button" class="exp-round-btn" data-month-step="${-step}" aria-label="${unit} trước">${ICONS.prev}</button>
      <label class="exp-period-label tabular-nums"><span>${escapeHtml(label)}</span>${picker}</label>
      <button type="button" class="exp-round-btn" data-month-step="${step}" aria-label="${unit} sau">${ICONS.next}</button>
    </div>
  `;
}

function transactionHtml(item, showDate = false) {
  const { name } = getCategoryMeta(item.category, item.type);
  const isIncome = item.type === 'income';
  const describe = `${name} ${formatVnd(item.amount)}`;
  const details = [showDate ? formatViShortDate(item.date) : '', item.note].filter(Boolean).join(' · ');
  return `
    <div class="exp-txn">
      ${categoryIconHtml(item.category, item.type)}
      <div class="exp-txn-main">
        <span class="exp-txn-cat">${escapeHtml(name)}</span>
        ${details ? `<span class="exp-txn-note" title="${escapeHtml(details)}">${escapeHtml(details)}</span>` : ''}
      </div>
      <div class="exp-txn-side">
        <span class="exp-txn-amount tabular-nums ${isIncome ? 'exp-income' : 'exp-expense'}">${isIncome ? '+' : '-'}${escapeHtml(formatVnd(item.amount))}</span>
        <div class="exp-txn-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-edit-id="${escapeHtml(item.id)}" aria-label="Sửa ${escapeHtml(describe)}">Sửa</button>
          <button type="button" class="btn btn-ghost btn-sm exp-expense" data-del-id="${escapeHtml(item.id)}" aria-label="Xóa ${escapeHtml(describe)}">Xóa</button>
        </div>
      </div>
    </div>
  `;
}

function progressHtml(pct, status) {
  return `<span class="exp-bar"><span class="exp-bar-fill ${status}" style="width:${clamp(pct, 0, 100)}%"></span></span>`;
}

function budgetRowHtml({ target, category = '', name, icon, limit, spent, pct, status }) {
  const hasLimit = limit > 0;
  const remaining = limit - spent;
  return `
    <button type="button" class="exp-budget-row" data-budget-target="${target}" data-budget-cat="${escapeHtml(category)}">
      ${icon}
      <span class="exp-budget-body">
        <span class="exp-budget-line">
          <strong>${escapeHtml(name)}</strong>
          <span class="tabular-nums ${hasLimit && remaining < 0 ? 'exp-expense' : 'exp-muted'}">${hasLimit ? `Còn lại: ${escapeHtml(formatVnd(remaining))}` : 'Chưa đặt'}</span>
        </span>
        <span class="exp-budget-track">
          ${progressHtml(hasLimit ? pct : 0, status)}
          <span class="exp-budget-pct tabular-nums">${hasLimit ? `${pct}%` : ''}</span>
        </span>
        <span class="exp-budget-line exp-muted tabular-nums">
          <span>Ngân sách ${hasLimit ? escapeHtml(formatVnd(limit)) : 'Chưa đặt'}</span>
          <span>Chi tiêu ${escapeHtml(formatVnd(spent))}</span>
        </span>
      </span>
    </button>
  `;
}

/* ---------- Report charts ---------- */

/** Moves labels of one side apart so that they stay `gap` away from each other inside the chart. */
function spreadLabels(labels, minY, maxY) {
  labels.sort((a, b) => a.y - b.y);
  const gap = labels.length > 1 ? Math.min(32, (maxY - minY) / (labels.length - 1)) : 32;
  labels.forEach((label, i) => {
    label.y = Math.max(label.y, i === 0 ? minY : labels[i - 1].y + gap);
  });
  for (let i = labels.length - 1; i >= 0; i--) {
    labels[i].y = Math.min(labels[i].y, i === labels.length - 1 ? maxY : labels[i + 1].y - gap);
  }
  return gap;
}

function donutHtml(breakdown, total, type) {
  if (total <= 0) {
    return `<div class="empty-state">Chưa có khoản ${type === 'income' ? 'thu' : 'chi'} nào trong kỳ này.</div>`;
  }
  const cx = 270;
  const cy = 140;
  const radius = 74;
  const ringWidth = 34;
  const outer = radius + ringWidth / 2;
  const circumference = 2 * Math.PI * radius;

  const sides = { left: [], right: [] };
  let startFrac = 0;
  const slices = breakdown
    .map((entry) => {
      const frac = entry.amount / total;
      const len = frac * circumference;
      const angle = (startFrac + frac / 2) * 2 * Math.PI - Math.PI / 2;
      const offset = startFrac * circumference;
      startFrac += frac;
      if (entry.pctExact >= 4) {
        const side = Math.cos(angle) >= 0 ? 'right' : 'left';
        sides[side].push({ entry, angle, y: cy + (outer + 16) * Math.sin(angle) });
      }
      return `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${escapeHtml(entry.color)}" stroke-width="${ringWidth}" stroke-dasharray="${len.toFixed(2)} ${(circumference - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"><title>${escapeHtml(entry.category)}: ${escapeHtml(formatVnd(entry.amount))} (${formatPct(entry.pctExact)} %)</title></circle>`;
    })
    .join('');

  const callouts = Object.entries(sides)
    .map(([side, labels]) => {
      const gap = spreadLabels(labels, 20, 260);
      const twoLines = gap >= 28;
      const dir = side === 'right' ? 1 : -1;
      const anchor = side === 'right' ? 'start' : 'end';
      const textX = cx + dir * 138;
      return labels
        .map(({ entry, angle, y }) => {
          const maxChars = twoLines ? 19 : 13;
          const chars = [...entry.category];
          const name = chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('')}…` : entry.category;
          const pct = `${formatPct(entry.pctExact)} %`;
          const points = [
            [cx + outer * Math.cos(angle), cy + outer * Math.sin(angle)],
            [cx + dir * 118, y],
            [cx + dir * 133, y],
          ].map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
          const text = twoLines
            ? `<text x="${textX}" y="${(y - 3).toFixed(1)}" text-anchor="${anchor}" class="exp-callout-pct">${pct}</text>
               <text x="${textX}" y="${(y + 11).toFixed(1)}" text-anchor="${anchor}" class="exp-callout-name">${escapeHtml(name)}</text>`
            : `<text x="${textX}" y="${(y + 4).toFixed(1)}" text-anchor="${anchor}" class="exp-callout-pct">${pct} <tspan class="exp-callout-name">${escapeHtml(name)}</tspan></text>`;
          return `<polyline points="${points}" fill="none" stroke="${escapeHtml(entry.color)}" stroke-width="1.3" />${text}`;
        })
        .join('');
    })
    .join('');

  return `
    <svg class="exp-donut" viewBox="0 0 540 280" role="img" aria-label="Tỷ lệ ${TYPE_LABELS[type]} theo danh mục">
      ${slices}
      ${callouts}
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" class="exp-donut-title">${type === 'income' ? 'Tổng thu' : 'Tổng chi'}</text>
      <text x="${cx}" y="${cy + 15}" text-anchor="middle" class="exp-donut-total">${escapeHtml(formatVnd(total, { compact: true }))}</text>
    </svg>
  `;
}

function yearTrendHtml(monthlySeries) {
  const max = Math.max(...monthlySeries.map((m) => Math.max(m.income, m.expense)));
  if (max <= 0) return '';
  const plotH = 110;
  const baseY = 122;
  const bar = (month, index, type) => {
    const value = month[type];
    if (value <= 0) return '';
    const height = Math.max(2, (value / max) * plotH);
    const x = index * 45 + (type === 'income' ? 8 : 24);
    return `<rect x="${x}" y="${(baseY - height).toFixed(1)}" width="13" height="${height.toFixed(1)}" rx="2.5" class="exp-trend-${type}"><title>Tháng ${month.month} - ${TYPE_LABELS[type]}: ${escapeHtml(formatVnd(value))}</title></rect>`;
  };
  return `
    <div class="exp-trend">
      <div class="exp-trend-head">
        <strong>Xu hướng 12 tháng</strong>
        <span><span class="exp-income">●</span> Thu nhập <span class="exp-expense">●</span> Chi tiêu</span>
      </div>
      <svg viewBox="0 0 540 142" role="img" aria-label="Thu nhập và chi tiêu theo từng tháng trong năm">
        <line x1="0" y1="${baseY}" x2="540" y2="${baseY}" class="exp-trend-axis" />
        ${monthlySeries
          .map((m, i) => `${bar(m, i, 'income')}${bar(m, i, 'expense')}<text x="${i * 45 + 22.5}" y="137" text-anchor="middle" class="exp-trend-label">${Number(m.month)}</text>`)
          .join('')}
      </svg>
    </div>
  `;
}

export async function mount(container, ctx) {
  const today = toDateStr(new Date());
  if (!hasDraft()) {
    entryDraft = {
      type: 'expense',
      date: today,
      amount: '',
      note: '',
      category: { expense: '', income: '' }, // the first visible one, see loadData
    };
  }
  const state = {
    tab: 'entry',
    selectedDate: today,
    selectedMonth: today.slice(0, 7),
    // Form contents live here so a re-render (e.g. after a storage event) never loses typed text
    entry: entryDraft,
    edit: null,
    calendarDate: today,
    calendarOnlyDay: false,
    search: '',
    reportScope: 'month',
    reportType: 'expense',
    reportCategory: null,
    modal: null,
    budgetCategory: '',
    categoryType: 'expense',
    // Category being added (`original` null) or changed; null while the list is shown
    categoryEdit: null,
    saving: false,
    expenses: [],
    budget: null,
    deletedItem: null,
  };

  let destroyed = false;
  let undoTimer = null;
  let dayTimer = null;
  let lastToday = today;
  let modalOpener = null;
  let canClose = null;
  let textBeforeInput = '';
  let isRendering = false;

  // Removes only the banner, so an open modal keeps whatever the user has typed.
  function clearUndo() {
    clearTimeout(undoTimer);
    undoTimer = null;
    state.deletedItem = null;
    container.querySelector('.exp-undo')?.remove();
  }

  function renderUndo() {
    if (!state.deletedItem) return '';
    return `
      <div class="exp-undo" role="status">
        <span>Đã xóa giao dịch ${escapeHtml(formatVnd(state.deletedItem.amount))}</span>
        <span aria-hidden="true">·</span>
        <button type="button" class="exp-undo-btn" data-undo-delete="1">Hoàn tác</button>
      </div>
    `;
  }

  function setMonth(monthStr) {
    state.selectedMonth = monthStr;
    if (state.calendarDate?.startsWith(monthStr)) return;
    state.calendarDate = state.selectedDate.startsWith(monthStr) ? state.selectedDate : null;
    state.calendarOnlyDay = false;
  }

  function checkDayRollover() {
    const now = toDateStr(new Date());
    if (destroyed || now === lastToday) return;
    const previous = lastToday;
    lastToday = now;
    state.selectedDate = now;
    // A half-typed transaction keeps the date the user sees next to it
    if (state.entry.date === previous && !state.entry.amount && !state.entry.note) state.entry.date = now;
    if (state.selectedMonth === previous.slice(0, 7)) {
      if (state.calendarDate === previous) state.calendarDate = now;
      setMonth(now.slice(0, 7));
    }
    if (!state.modal && !state.saving) render();
  }

  async function loadData() {
    const [expenses, budget] = await Promise.all([listExpenses(), getBudget()]);
    state.expenses = expenses;
    state.budget = budget;
    setSavedCategories(budget.categories);
    for (const type of ['expense', 'income']) {
      const names = visibleCategoryNames(type);
      if (!names.includes(state.entry.category[type])) [state.entry.category[type]] = names;
    }
  }

  /* ---------- Tab bar & alerts ---------- */

  function isCurrentMonth(monthStr) {
    return monthStr === state.selectedDate.slice(0, 7);
  }

  function computeAlerts() {
    // The entry tab has no month navigator: its alerts follow the date being entered
    const summary = computeExpenseSummary(state.expenses, state.budget, {
      dateStr: state.selectedDate,
      monthStr: state.tab === 'entry' ? state.entry.date.slice(0, 7) : state.selectedMonth,
    });
    const alerts = [];
    // Today's limit says nothing about another month
    const dailyStatus = isCurrentMonth(summary.monthStr) ? summary.dailyStatus : 'ok';
    if (dailyStatus === 'danger') {
      alerts.push({ level: 'danger', text: `Chi tiêu ngày ${formatViShortDate(summary.dateStr)} đã vượt ngân sách ngày (${formatVnd(summary.todaySpent)} / ${formatVnd(summary.dailyLimitVnd)} — ${summary.dailyPct}%).` });
    } else if (dailyStatus === 'warning') {
      alerts.push({ level: 'warning', text: `Chi tiêu ngày ${formatViShortDate(summary.dateStr)} đã đạt ${summary.dailyPct}% hạn mức ngày (${formatVnd(summary.todaySpent)} / ${formatVnd(summary.dailyLimitVnd)}).` });
    }
    const month = formatViMonth(summary.monthStr);
    if (summary.monthlyStatus === 'danger') {
      alerts.push({ level: 'danger', text: `${month}: Tổng chi đã vượt ngân sách tháng (${formatVnd(summary.monthSpent)} / ${formatVnd(summary.monthlyLimitVnd)} — ${summary.monthlyPct}%).` });
    } else if (summary.monthlyStatus === 'warning') {
      alerts.push({ level: 'warning', text: `${month}: Tổng chi đã đạt ${summary.monthlyPct}% ngân sách tháng (${formatVnd(summary.monthSpent)} / ${formatVnd(summary.monthlyLimitVnd)}).` });
    }

    const categoriesWith = (status) => summary.byCategory
      .filter((c) => c.status === status)
      .map((c) => `${c.category} (${formatVnd(c.amount)} / ${formatVnd(c.limit)} — ${c.limitPct}%)`)
      .join(', ');
    const overCategories = categoriesWith('danger');
    const nearCategories = categoriesWith('warning');
    if (overCategories) alerts.push({ level: 'danger', text: `${month}: Đã vượt hạn mức danh mục ${overCategories}.` });
    if (nearCategories) alerts.push({ level: 'warning', text: `${month}: Sắp chạm hạn mức danh mục ${nearCategories}.` });
    return alerts;
  }

  /** All alerts on the budget tab, only the most serious one while entering; elsewhere the tab dot is enough. */
  function renderAlerts(alerts) {
    if (state.tab === 'budget') {
      return alerts.map((a) => `<div class="exp-alert ${a.level}">${escapeHtml(a.text)}</div>`).join('');
    }
    if (state.tab !== 'entry' || alerts.length === 0) return '';
    const main = alerts.find((a) => a.level === 'danger') || alerts[0];
    return `
      <div class="exp-alert exp-alert-line ${main.level}">
        <span title="${escapeHtml(main.text)}">${escapeHtml(main.text)}</span>
        <button type="button" class="exp-alert-more" data-tab-key="budget" data-month="${escapeHtml(state.entry.date.slice(0, 7))}">${alerts.length > 1 ? `Xem cả ${alerts.length} cảnh báo` : 'Xem ngân sách'}</button>
      </div>
    `;
  }

  function renderTop() {
    const alerts = computeAlerts();
    const dot = alerts.length > 0
      ? '<span class="exp-tab-dot" role="img" aria-label="Có cảnh báo ngân sách"></span>'
      : '';
    return `
      <nav class="exp-tabs" aria-label="Sổ thu chi">
        ${TABS
          .map(({ key, label, icon }) => `<button type="button" class="exp-tab ${state.tab === key ? 'active' : ''}" data-tab-key="${key}" ${state.tab === key ? 'aria-current="page"' : ''} ${key === 'entry' ? 'title="Ctrl+N"' : ''}>${icon}<span>${label}</span>${key === 'budget' ? dot : ''}</button>`)
          .join('')}
      </nav>
      ${renderAlerts(alerts)}
    `;
  }

  /* ---------- Entry tab ---------- */

  /** Fields shared by the entry card and the edit modal; `draft` is state.entry or state.edit. */
  function renderFields(draft, prefix, categories) {
    const selected = draft.category[draft.type];
    return `
      ${segmentedHtml(Object.entries(TYPE_LABELS), draft.type, 'data-draft-type', 'Loại giao dịch')}
      <div class="exp-field">
        <span class="exp-field-label">Ngày</span>
        <div class="exp-date-row">
          <button type="button" class="exp-round-btn" data-date-step="-1" aria-label="Ngày trước">${ICONS.prev}</button>
          <label class="exp-date-pill tabular-nums">
            <span data-date-text="1">${escapeHtml(formatFullDate(draft.date))}</span>
            <input class="exp-native-picker" id="${prefix}-date" name="date" type="date" max="9999-12-31" value="${escapeHtml(draft.date)}" aria-label="Ngày giao dịch" />
          </label>
          <button type="button" class="exp-round-btn" data-date-step="1" aria-label="Ngày sau">${ICONS.next}</button>
        </div>
      </div>
      <div class="exp-field">
        <label class="exp-field-label" for="${prefix}-note">Ghi chú</label>
        <input class="input" id="${prefix}-note" name="note" type="text" maxlength="140" placeholder="Thêm ghi chú" autocomplete="off" value="${escapeHtml(draft.note)}" />
      </div>
      <div class="exp-field">
        <label class="exp-field-label" for="${prefix}-amount">${AMOUNT_LABELS[draft.type]}</label>
        <div>
          <div class="exp-amount-box">
            <input class="exp-amount-input tabular-nums" id="${prefix}-amount" name="amount" type="text" inputmode="numeric" placeholder="0" autocomplete="off" spellcheck="false" value="${escapeHtml(draft.amount)}" />
            <span aria-hidden="true">₫</span>
          </div>
          <div class="exp-chips">
            <button type="button" class="exp-chip" data-amount-chip="thousand" aria-label="Thêm ba số không">.000</button>
            ${AMOUNT_PRESETS.map((n) => `<button type="button" class="exp-chip tabular-nums" data-amount-chip="${n}">${formatNumber(n)}</button>`).join('')}
          </div>
        </div>
      </div>
      <div class="exp-tiles-head">
        <span class="exp-field-label">Danh mục</span>
        ${prefix === 'exp' ? '<button type="button" class="exp-link-btn" id="btn-open-categories">Thêm, sửa danh mục</button>' : ''}
      </div>
      <div class="exp-tiles" role="group" aria-label="Danh mục">
        ${categories
          .map((category) => `
            <button type="button" class="exp-tile ${category === selected ? 'active' : ''}" data-category="${escapeHtml(category)}" aria-pressed="${category === selected}">
              ${categoryIconHtml(category, draft.type)}
              <span class="exp-tile-label">${escapeHtml(category)}</span>
            </button>
          `)
          .join('')}
      </div>
      <div class="exp-form-error" role="alert" hidden></div>
    `;
  }

  function renderEntrySide() {
    const { date } = state.entry;
    const monthStr = date.slice(0, 7);
    const summary = computeExpenseSummary(state.expenses, state.budget, { dateStr: date, monthStr });
    const dayItems = state.expenses.filter((e) => e.date === date);
    const recentItems = dayItems.length > 0
      ? []
      : state.expenses.filter((e) => e.date.startsWith(monthStr)).slice(0, RECENT_COUNT);

    let list = '<div class="empty-state"><div class="empty-state-title">Chưa có giao dịch</div><div>Nhập khoản đầu tiên của tháng ở biểu mẫu bên cạnh.</div></div>';
    if (dayItems.length > 0) {
      list = `<h3 class="exp-subheading">Giao dịch trong ngày (${dayItems.length})</h3>${dayItems.map((e) => transactionHtml(e)).join('')}`;
    } else if (recentItems.length > 0) {
      list = `
        <p class="exp-muted">Ngày này chưa có giao dịch.</p>
        <h3 class="exp-subheading">Gần nhất trong ${escapeHtml(formatViMonth(monthStr).toLowerCase())}</h3>
        ${recentItems.map((e) => transactionHtml(e, true)).join('')}
      `;
    }

    return `
      <h2 class="exp-section-title tabular-nums">${escapeHtml(formatFullDate(date))}</h2>
      <div class="exp-day-summary">
        <div><span class="exp-muted">Chi ngày này</span><strong class="exp-expense tabular-nums">${escapeHtml(formatVnd(summary.todaySpent))}</strong></div>
        <div><span class="exp-muted">Thu ngày này</span><strong class="exp-income tabular-nums">${escapeHtml(formatVnd(summary.todayIncome))}</strong></div>
      </div>
      ${summary.dailyLimitVnd > 0
        ? `<div class="exp-day-budget">
            ${progressHtml(summary.dailyPct, summary.dailyStatus)}
            <div class="exp-budget-line exp-muted tabular-nums"><span>Hạn mức ngày ${escapeHtml(formatVnd(summary.dailyLimitVnd))}</span><span>${summary.dailyPct}%</span></div>
          </div>`
        : ''}
      ${list}
    `;
  }

  function renderEntryTab() {
    const { type } = state.entry;
    return `
      <div class="exp-entry-grid">
        <section class="card" aria-label="Nhập giao dịch">
          <form id="exp-form" novalidate>
            ${renderFields(state.entry, 'exp', visibleCategoryNames(type))}
            <div class="exp-submit-bar">
              <button type="submit" class="btn btn-primary exp-submit">Nhập khoản ${AMOUNT_LABELS[type]}</button>
            </div>
          </form>
        </section>
        <section class="card" id="exp-entry-side" aria-label="Giao dịch gần đây">${renderEntrySide()}</section>
      </div>
    `;
  }

  /* ---------- Calendar tab ---------- */

  /** Newest matches of every month grouped by day, plus how many transactions match in total. */
  function searchTransactions(query) {
    const matches = state.expenses.filter((e) => searchKey(e.category).includes(query) || searchKey(e.note).includes(query));
    const groups = new Map();
    for (const item of matches.slice(0, SEARCH_LIMIT)) {
      if (!groups.has(item.date)) {
        groups.set(item.date, { dateStr: item.date, isoWeekday: getIsoWeekday(item.date), items: [] });
      }
      groups.get(item.date).items.push(item);
    }
    return { groups: [...groups.values()], count: matches.length };
  }

  function monthGroups(calendar, selected, onlyDay) {
    const days = calendar.groupedDays;
    if (onlyDay) return days.filter((day) => day.dateStr === selected);
    if (!selected || days.length === 0 || days.some((day) => day.dateStr === selected)) return days;
    // The selected day is listed even without transactions, so clicking it always shows an answer
    return [...days, { dateStr: selected, isoWeekday: getIsoWeekday(selected), items: [] }]
      .sort((a, b) => b.dateStr.localeCompare(a.dateStr));
  }

  function renderLedger(calendar) {
    const selected = state.calendarDate;
    const query = searchKey(state.search);
    const onlyDay = state.calendarOnlyDay && Boolean(selected);
    const { groups, count } = query ? searchTransactions(query) : { groups: monthGroups(calendar, selected, onlyDay) };

    let actions = '';
    if (query) {
      const shown = count > SEARCH_LIMIT ? `hiện ${SEARCH_LIMIT} khoản gần nhất` : 'trong mọi tháng';
      actions = `<span class="exp-muted">${formatNumber(count)} giao dịch, ${shown}</span>`;
    } else if (selected) {
      actions = `
        <div class="exp-ledger-actions">
          ${segmentedHtml([['month', 'Cả tháng'], ['day', `Chỉ ngày ${formatViShortDate(selected)}`]], onlyDay ? 'day' : 'month', 'data-ledger-scope', 'Phạm vi danh sách')}
          <button type="button" class="btn btn-sm" data-add-date="${escapeHtml(selected)}">+ Ghi ngày ${escapeHtml(formatViShortDate(selected))}</button>
        </div>
      `;
    }

    const emptyText = query ? 'Không tìm thấy giao dịch phù hợp.' : `Chưa có giao dịch trong ${onlyDay ? 'ngày' : 'tháng'} này.`;
    const body = groups
      .map((day) => {
        // Net of the listed rows, so the header always matches a filtered list
        const net = day.items.reduce((sum, e) => sum + (e.type === 'expense' ? -e.amount : e.amount), 0);
        return `
          <div class="exp-day-group ${day.dateStr === selected ? 'selected' : ''}">
            <div class="exp-day-head tabular-nums">
              <span>${query ? escapeHtml(formatFullDate(day.dateStr)) : `${escapeHtml(formatViShortDate(day.dateStr))} (${weekdayLabel(day.isoWeekday)})`}</span>
              ${day.items.length > 0 ? `<span class="${net < 0 ? 'exp-expense' : 'exp-income'}">${escapeHtml(formatVnd(net, { showSign: true }))}</span>` : ''}
            </div>
            ${day.items.map((e) => transactionHtml(e)).join('') || '<div class="exp-day-empty exp-muted">Chưa có giao dịch.</div>'}
          </div>
        `;
      })
      .join('');

    return `
      <div class="exp-toolbar">
        <h2 class="exp-section-title">${query ? 'Kết quả tìm kiếm' : 'Giao dịch'}</h2>
        ${actions}
      </div>
      <div class="exp-ledger-list" data-month="${escapeHtml(state.selectedMonth)}">
        ${body || `<div class="empty-state">${emptyText}</div>`}
      </div>
    `;
  }

  function renderCalendarCell(cell) {
    const classes = ['exp-cal-cell'];
    if (!cell.inMonth) classes.push('outside');
    if (cell.dateStr === state.selectedDate) classes.push('today');
    if (cell.dateStr === state.calendarDate) classes.push('selected');
    if (cell.isoWeekday === 6) classes.push('sat');
    if (cell.isoWeekday === 7) classes.push('sun');
    const label = [
      formatFullDate(cell.dateStr),
      cell.income > 0 ? `thu ${formatVnd(cell.income)}` : '',
      cell.expense > 0 ? `chi ${formatVnd(cell.expense)}` : '',
    ].filter(Boolean).join(', ');
    return `
      <button type="button" class="${classes.join(' ')}" data-cal-date="${cell.dateStr}" aria-pressed="${cell.dateStr === state.calendarDate}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
        <span class="exp-cal-day">${cell.dayNum}</span>
        ${cell.income > 0 ? `<span class="exp-cal-amount exp-income">${formatNumber(cell.income)}</span>` : ''}
        ${cell.expense > 0 ? `<span class="exp-cal-amount exp-expense">${formatNumber(cell.expense)}</span>` : ''}
      </button>
    `;
  }

  function renderCalendarTab() {
    const calendar = buildMonthCalendar(state.expenses, state.selectedMonth);
    return `
      <div class="exp-toolbar">
        ${periodNavHtml(monthLabel(state.selectedMonth), state.selectedMonth)}
        <label class="exp-search">
          ${ICONS.search}
          <input class="input" id="exp-search" type="search" placeholder="Tìm trong mọi tháng..." aria-label="Tìm ghi chú hoặc danh mục trong mọi tháng" value="${escapeHtml(state.search)}" />
        </label>
      </div>
      <div class="exp-cal-layout ${searchKey(state.search) ? 'searching' : ''}">
        <section class="card exp-calendar" aria-label="Lịch thu chi">
          <div class="exp-cal-grid exp-cal-head">
            ${[1, 2, 3, 4, 5, 6, 7].map((d) => `<span class="${d === 6 ? 'sat' : ''}${d === 7 ? 'sun' : ''}">${weekdayLabel(d)}</span>`).join('')}
          </div>
          <div class="exp-cal-grid tabular-nums">${calendar.cells.map(renderCalendarCell).join('')}</div>
          <div class="exp-month-strip">
            <div><span class="exp-muted">Thu nhập</span><strong class="exp-income tabular-nums">${escapeHtml(formatVnd(calendar.monthIncome))}</strong></div>
            <div><span class="exp-muted">Chi tiêu</span><strong class="exp-expense tabular-nums">${escapeHtml(formatVnd(calendar.monthExpense))}</strong></div>
            <div><span class="exp-muted">Tổng</span><strong class="${calendar.monthNet < 0 ? 'exp-expense' : 'exp-income'} tabular-nums">${escapeHtml(formatVnd(calendar.monthNet, { showSign: true }))}</strong></div>
          </div>
        </section>
        <section class="card" id="exp-ledger" aria-label="Giao dịch theo ngày">${renderLedger(calendar)}</section>
      </div>
    `;
  }

  /* ---------- Report tab ---------- */

  function renderReportTab() {
    const isYear = state.reportScope === 'year';
    const type = state.reportType;
    const report = computeReportSummary(state.expenses, {
      scope: state.reportScope,
      monthStr: state.selectedMonth,
      yearStr: state.selectedMonth.slice(0, 4),
    });
    const breakdown = type === 'income' ? report.incomeByCategory : report.expenseByCategory;
    const total = type === 'income' ? report.totalIncome : report.totalSpent;

    const rows = breakdown
      .map((entry) => {
        const isOpen = entry.category === state.reportCategory;
        const items = isOpen
          ? state.expenses.filter((e) => e.type === type && e.category === entry.category && e.date.startsWith(`${report.periodKey}-`))
          : [];
        return `
          <button type="button" class="exp-report-row ${isOpen ? 'open' : ''}" data-report-category="${escapeHtml(entry.category)}" aria-expanded="${isOpen}">
            ${categoryIconHtml(entry.category, type)}
            <strong>${escapeHtml(entry.category)}</strong>
            <span class="exp-report-amount tabular-nums">${escapeHtml(formatVnd(entry.amount))}</span>
            <span class="exp-report-pct tabular-nums">${formatPct(entry.pctExact)}%</span>
            <span class="exp-report-arrow" aria-hidden="true">▸</span>
          </button>
          ${isOpen ? `<div class="exp-report-drawer">${items.map((e) => transactionHtml(e, true)).join('')}</div>` : ''}
        `;
      })
      .join('');

    return `
      <div class="exp-toolbar">
        ${segmentedHtml([['month', 'Hàng tháng'], ['year', 'Hàng năm']], state.reportScope, 'data-report-scope', 'Kỳ báo cáo')}
        ${periodNavHtml(report.periodLabel, state.selectedMonth, isYear ? 12 : 1)}
      </div>
      <div class="exp-report-summary">
        <div class="card"><span class="exp-muted">Chi tiêu</span><strong class="exp-expense tabular-nums">${escapeHtml(formatVnd(-report.totalSpent))}</strong></div>
        <div class="card"><span class="exp-muted">Thu nhập</span><strong class="exp-income tabular-nums">${escapeHtml(formatVnd(report.totalIncome, { showSign: true }))}</strong></div>
        <div class="card exp-report-net"><span class="exp-muted">Thu chi</span><strong class="tabular-nums">${escapeHtml(formatVnd(report.netBalance, { showSign: true }))}</strong></div>
      </div>
      <section class="card" aria-label="Phân bổ theo danh mục">
        ${segmentedHtml(Object.entries(TYPE_LABELS), type, 'data-report-type', 'Loại báo cáo')}
        <div class="exp-report-grid">
          <div>
            ${donutHtml(breakdown, total, type)}
            ${isYear ? yearTrendHtml(report.monthlySeries) : ''}
          </div>
          <div>${rows}</div>
        </div>
      </section>
    `;
  }

  /* ---------- Budget tab ---------- */

  function renderBudgetTab() {
    const summary = computeExpenseSummary(state.expenses, state.budget, {
      dateStr: state.selectedDate,
      monthStr: state.selectedMonth,
    });
    const limits = state.budget.categoryLimits || {};
    const spentByCategory = new Map(summary.byCategory.map((c) => [c.category, c]));
    const rank = (row) => (row.limit > 0 ? 0 : row.spent > 0 ? 1 : 2);
    const categoryRows = [...new Set([
      ...visibleCategoryNames('expense'),
      ...spentByCategory.keys(),
      ...Object.keys(limits).filter((c) => limits[c] > 0),
    ])]
      .filter((c) => !INCOME_ONLY_CATEGORIES.includes(c))
      .map((category) => {
        const spent = spentByCategory.get(category);
        return {
          target: 'category',
          category,
          name: category,
          icon: categoryIconHtml(category, 'expense'),
          limit: Number(limits[category]) || 0,
          spent: spent?.amount || 0,
          pct: spent?.limitPct || 0,
          status: spent?.status || 'ok',
        };
      })
      .sort((a, b) => rank(a) - rank(b) || b.spent - a.spent);

    return `
      <div class="exp-toolbar">
        ${periodNavHtml(monthLabel(state.selectedMonth), state.selectedMonth)}
        <button type="button" class="btn" id="btn-open-budget">${ICONS.sliders} Cài đặt ngân sách</button>
      </div>
      <section class="card exp-budget-list" aria-label="Ngân sách tổng">
        ${budgetRowHtml({
          target: 'monthly',
          name: 'Tổng ngân sách tháng',
          icon: `<span class="exp-cat-icon exp-income">${ICONS.wallet}</span>`,
          limit: summary.monthlyLimitVnd,
          spent: summary.monthSpent,
          pct: summary.monthlyPct,
          status: summary.monthlyStatus,
        })}
        ${isCurrentMonth(state.selectedMonth)
          ? budgetRowHtml({
            target: 'daily',
            name: 'Hạn mức ngày hôm nay',
            icon: `<span class="exp-cat-icon exp-income">${ICONS.calendar}</span>`,
            limit: summary.dailyLimitVnd,
            spent: summary.todaySpent,
            pct: summary.dailyPct,
            status: summary.dailyStatus,
          })
          : ''}
      </section>
      <section class="card exp-budget-list" aria-label="Ngân sách theo danh mục">
        ${categoryRows.map(budgetRowHtml).join('')}
      </section>
    `;
  }

  /* ---------- Modals ---------- */

  function renderEditModal() {
    const draft = state.edit;
    // Its own category stays selectable even when hidden or no longer in the list
    const categories = [...new Set([
      ...visibleCategoryNames(draft.type),
      ...(draft.type === draft.ownType ? [draft.ownCategory] : []),
    ])];
    return `
      <div class="modal-backdrop" data-modal-backdrop="1">
        <div class="modal-dialog" role="dialog" aria-modal="true" aria-label="Chỉnh sửa giao dịch">
          <div class="modal-header">
            <h3 class="modal-title">Chỉnh sửa giao dịch</h3>
            <button type="button" class="btn btn-ghost btn-icon" data-close-modal="1" aria-label="Đóng">✕</button>
          </div>
          <form id="exp-edit-form" novalidate>
            ${renderFields(draft, 'exp-edit', categories)}
            <div class="modal-footer">
              <button type="button" class="btn" data-close-modal="1">Hủy</button>
              <button type="submit" class="btn btn-primary">Cập nhật</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function renderBudgetModal() {
    const b = state.budget;
    const limits = b.categoryLimits || {};
    const categories = [...new Set([
      ...visibleCategoryNames('expense'),
      ...Object.keys(limits).filter((c) => limits[c] > 0),
      // A clicked legacy row needs an input even before it has a limit
      ...(state.budgetCategory ? [state.budgetCategory] : []),
    ])].filter((c) => !INCOME_ONLY_CATEGORIES.includes(c));
    return `
      <div class="modal-backdrop" data-modal-backdrop="1">
        <div class="modal-dialog" role="dialog" aria-modal="true" aria-label="Cài đặt ngân sách">
          <div class="modal-header">
            <h3 class="modal-title">Cài đặt ngân sách VNĐ</h3>
            <button type="button" class="btn btn-ghost btn-icon" data-close-modal="1" aria-label="Đóng">✕</button>
          </div>
          <form id="budget-form" novalidate>
            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="b-daily">Hạn mức ngày (VNĐ)</label>
                ${limitInputHtml('id="b-daily" data-limit="ngày"', b.dailyLimitVnd)}
              </div>
              <div class="form-group">
                <label class="form-label" for="b-monthly">Hạn mức tháng (VNĐ)</label>
                ${limitInputHtml('id="b-monthly" data-limit="tháng"', b.monthlyLimitVnd)}
              </div>
            </div>
            <div class="form-group">
              <label class="form-label" for="b-warn">Ngưỡng cảnh báo vàng (%)</label>
              <input class="input tabular-nums" id="b-warn" name="warnThresholdPct" type="number" min="10" max="100" value="${b.warnThresholdPct}" />
            </div>
            <div class="form-group">
              <div class="form-label">Hạn mức tháng theo danh mục (để trống nếu không giới hạn)</div>
              <div class="exp-limit-grid">
                ${categories
                  .map((cat) => `
                    <label class="exp-limit-row">
                      <span class="exp-limit-name">${categoryIconHtml(cat, 'expense')}${escapeHtml(cat)}</span>
                      ${limitInputHtml(`data-limit="${escapeHtml(cat)}" data-cat-limit="${escapeHtml(cat)}"`, Number(limits[cat]))}
                    </label>
                  `)
                  .join('')}
              </div>
            </div>
            <div class="exp-form-error" role="alert" hidden></div>
            <div class="modal-footer">
              <button type="button" class="btn" data-close-modal="1">Hủy</button>
              <button type="submit" class="btn btn-primary">Lưu ngân sách</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  function countTransactions(type, name) {
    return state.expenses.filter((e) => e.type === type && e.category === name).length;
  }

  function renderCategoryList() {
    const type = state.categoryType;
    const rows = [...listCategories(type)]
      .sort((a, b) => a.hidden - b.hidden)
      .map(({ name, hidden }) => {
        const count = countTransactions(type, name);
        return `
          <div class="exp-cat-row ${hidden ? 'is-hidden' : ''}">
            ${categoryIconHtml(name, type)}
            <div class="exp-txn-main">
              <span class="exp-txn-cat">${escapeHtml(name)}</span>
              <span class="exp-txn-note">${hidden ? 'Đang ẩn · ' : ''}${count > 0 ? `${formatNumber(count)} giao dịch` : 'Chưa có giao dịch'}</span>
            </div>
            <button type="button" class="btn btn-sm" data-cat-edit="${escapeHtml(name)}" aria-label="Sửa danh mục ${escapeHtml(name)}">Sửa</button>
            <button type="button" class="btn btn-sm" data-cat-toggle="${escapeHtml(name)}" aria-label="${hidden ? 'Hiện' : 'Ẩn'} danh mục ${escapeHtml(name)}">${hidden ? 'Hiện' : 'Ẩn'}</button>
          </div>
        `;
      })
      .join('');
    return `
      ${segmentedHtml(Object.entries(TYPE_LABELS), type, 'data-cat-type', 'Loại danh mục')}
      <button type="button" class="btn btn-primary exp-cat-add" data-cat-add="1">+ Thêm danh mục ${TYPE_LABELS[type].toLowerCase()}</button>
      <p class="exp-muted">Ẩn chỉ bỏ danh mục khỏi ô chọn khi nhập, giao dịch cũ vẫn còn nguyên.</p>
      <div>${rows}</div>
    `;
  }

  function renderCategoryForm() {
    const { original, name, icon, color } = state.categoryEdit;
    const count = original ? countTransactions(state.categoryType, original) : 0;
    const canDelete = original && count === 0 && !EXPENSE_CATEGORIES.includes(original);
    return `
      <form id="exp-cat-form" novalidate>
        <div class="form-group">
          <label class="form-label" for="exp-cat-name">Tên danh mục</label>
          <input class="input" id="exp-cat-name" type="text" maxlength="30" placeholder="VD: Trà sữa" autocomplete="off" value="${escapeHtml(name)}" />
          ${count > 0 ? `<span class="exp-muted">Đổi tên sẽ áp dụng cho cả ${formatNumber(count)} giao dịch cũ.</span>` : ''}
        </div>
        <div class="form-group">
          <div class="form-label">Biểu tượng</div>
          <div class="exp-cat-choices" role="group" aria-label="Biểu tượng" style="color:${escapeHtml(color)}">
            ${CATEGORY_ICON_CHOICES
              .map((c) => `<button type="button" class="exp-cat-choice ${c.key === icon ? 'active' : ''}" data-cat-icon="${c.key}" aria-pressed="${c.key === icon}" aria-label="${escapeHtml(c.label)}" title="${escapeHtml(c.label)}">${c.iconSvg}</button>`)
              .join('')}
          </div>
        </div>
        <div class="form-group">
          <div class="form-label">Màu</div>
          <div class="exp-cat-choices" role="group" aria-label="Màu">
            ${CATEGORY_COLOR_CHOICES
              .map((c, i) => `<button type="button" class="exp-cat-choice ${c === color ? 'active' : ''}" data-cat-color="${c}" aria-pressed="${c === color}" aria-label="Màu ${i + 1}"><span class="exp-cat-swatch" style="background:${c}"></span></button>`)
              .join('')}
          </div>
        </div>
        <div class="exp-form-error" role="alert" hidden></div>
        <div class="modal-footer">
          ${canDelete ? `<button type="button" class="btn exp-expense exp-cat-delete" data-cat-delete="${escapeHtml(original)}">Xóa danh mục</button>` : ''}
          <button type="button" class="btn" data-cat-back="1">Quay lại</button>
          <button type="submit" class="btn btn-primary">${original ? 'Lưu' : 'Thêm'}</button>
        </div>
      </form>
    `;
  }

  function renderCategoryModal() {
    const { categoryEdit } = state;
    let title = 'Danh mục';
    if (categoryEdit) title = categoryEdit.original ? 'Sửa danh mục' : `Thêm danh mục ${TYPE_LABELS[state.categoryType].toLowerCase()}`;
    return `
      <div class="modal-backdrop" data-modal-backdrop="1">
        <div class="modal-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
          <div class="modal-header">
            <h3 class="modal-title">${escapeHtml(title)}</h3>
            <button type="button" class="btn btn-ghost btn-icon" data-close-modal="1" aria-label="Đóng">✕</button>
          </div>
          ${categoryEdit ? renderCategoryForm() : renderCategoryList()}
        </div>
      </div>
    `;
  }

  function renderModal() {
    if (state.modal === 'categories') return renderCategoryModal();
    if (state.modal === 'edit') return renderEditModal();
    if (state.modal === 'budget') return renderBudgetModal();
    return '';
  }

  /* ---------- Rendering & focus ---------- */

  /** Selector that finds the same control again after a re-render. */
  function focusSelector(el) {
    if (!el || el === container || !container.contains(el)) return null;
    const scope = el.closest('.modal-dialog') ? '.modal-dialog ' : '';
    if (el.id) return `${scope}#${CSS.escape(el.id)}`;
    const attrs = [...el.attributes].filter((a) => a.name.startsWith('data-'));
    if (attrs.length === 0) return null;
    return scope + el.tagName.toLowerCase() + attrs.map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
  }

  function render() {
    if (destroyed || !state.budget) return;
    const active = document.activeElement;
    const selector = focusSelector(active);
    const caret = selector && active.matches('input[type="text"], input[type="search"]')
      ? [active.selectionStart, active.selectionEnd]
      : null;
    const dialogScroll = container.querySelector('.modal-dialog')?.scrollTop || 0;
    const oldList = container.querySelector('.exp-ledger-list');
    const listScroll = oldList?.dataset.month === state.selectedMonth ? oldList.scrollTop : 0;

    const renderTab = {
      entry: renderEntryTab,
      calendar: renderCalendarTab,
      report: renderReportTab,
      budget: renderBudgetTab,
    }[state.tab];

    isRendering = true;
    container.innerHTML = `
      <h1 class="page-title exp-title">Sổ thu chi</h1>
      <div id="exp-top">${renderTop()}</div>
      ${renderTab()}
      ${renderUndo()}
      ${renderModal()}
    `;
    isRendering = false;

    const dialog = container.querySelector('.modal-dialog');
    if (dialog) dialog.scrollTop = dialogScroll;
    const list = container.querySelector('.exp-ledger-list');
    if (list) list.scrollTop = listScroll;
    const next = selector ? container.querySelector(selector) : null;
    next?.focus({ preventScroll: true });
    if (next && caret) next.setSelectionRange(caret[0], caret[1]);
  }

  /** Shows the clicked day's transactions: first inside the list, then in the window if the list is off-screen. */
  function revealSelectedDay() {
    const list = container.querySelector('.exp-ledger-list');
    const day = container.querySelector('.exp-day-group.selected');
    if (list && day) list.scrollTop += day.getBoundingClientRect().top - list.getBoundingClientRect().top;
    (day || container.querySelector('#exp-ledger'))?.scrollIntoView({ block: 'nearest' });
  }

  // Transactions and categories are kept in `state`: choosing one of their tiles replaces the form
  function readModal() {
    if (state.modal === 'budget') return readFields(container.querySelector('.modal-dialog'));
    return JSON.stringify([state.edit, state.categoryEdit]);
  }

  function guardModal() {
    canClose = createCloseGuard(readModal, (message, type) => ctx?.showToast?.(message, type));
  }

  function requestClose(options) {
    if (state.modal && canClose(options)) closeModal();
  }

  function openModal(modal, inputSelector) {
    modalOpener = focusSelector(document.activeElement);
    state.modal = modal;
    render();
    guardModal();
    const input = container.querySelector(`.modal-dialog ${inputSelector}`);
    input?.focus();
    input?.select?.();
  }

  function openEditModal(id) {
    const item = state.expenses.find((e) => e.id === id);
    if (!item) return;
    const valid = item.type === 'income' ? INCOME_TYPE_CATEGORIES : EXPENSE_TYPE_CATEGORIES;
    // Old records may hold a category that is not valid for their type.
    const isMismatched = EXPENSE_CATEGORIES.includes(item.category) && !valid.includes(item.category)
      && !listCategories(item.type).some((c) => c.name === item.category);
    const category = isMismatched ? 'Khác' : item.category;
    state.edit = {
      id: item.id,
      type: item.type,
      date: item.date,
      amount: formatNumber(item.amount),
      note: item.note || '',
      ownType: item.type,
      ownCategory: category,
      category: {
        expense: visibleCategoryNames('expense')[0],
        income: visibleCategoryNames('income')[0],
        [item.type]: category,
      },
    };
    openModal('edit', '#exp-edit-amount');
  }

  function openBudgetModal(target, category = '') {
    state.budgetCategory = target === 'category' ? category : '';
    const inputSelector = target === 'category'
      ? `[data-cat-limit="${CSS.escape(category)}"]`
      : (target === 'daily' ? '#b-daily' : '#b-monthly');
    openModal('budget', inputSelector);
  }

  function closeModal() {
    if (!state.modal || state.saving) return;
    state.modal = null;
    state.edit = null;
    state.budgetCategory = '';
    state.categoryEdit = null;
    render();
    if (modalOpener) container.querySelector(modalOpener)?.focus({ preventScroll: true });
    modalOpener = null;
  }

  /* ---------- Events ---------- */

  function draftFor(el) {
    return el.closest('#exp-edit-form') ? state.edit : state.entry;
  }

  function handleDraftClick(target) {
    const { draftType, dateStep, amountChip, category } = target.dataset;
    const draft = draftFor(target);
    if (draftType) {
      draft.type = draftType;
    } else if (dateStep) {
      draft.date = addDays(draft.date, Number(dateStep));
    } else if (amountChip === 'thousand') {
      const amount = parseVndInput(draft.amount);
      if (amount === null || amount >= 100000) return;
      draft.amount = formatNumber(amount * 1000);
    } else if (amountChip) {
      draft.amount = formatNumber(Number(amountChip));
    } else {
      draft.category[draft.type] = category;
    }
    render();
  }

  /** Back in the list: focus (and so scroll to) the category just worked on. */
  function focusCategoryRow(name) {
    const buttons = [...container.querySelectorAll('[data-cat-edit]')];
    const button = buttons.find((el) => el.dataset.catEdit === name) || container.querySelector('[data-cat-add]');
    button?.focus();
  }

  async function handleCategoryClick(data) {
    const type = state.categoryType;
    const edited = state.categoryEdit;
    if (data.catType) {
      state.categoryType = data.catType;
    } else if (data.catIcon) {
      state.categoryEdit.icon = data.catIcon;
    } else if (data.catColor) {
      state.categoryEdit.color = data.catColor;
    } else if (data.catBack) {
      state.categoryEdit = null;
    } else if (data.catAdd) {
      const used = new Set(listCategories(type).map((c) => c.color));
      const color = CATEGORY_COLOR_CHOICES.find((c) => !used.has(c)) || CATEGORY_COLOR_CHOICES[0];
      state.categoryEdit = { original: null, name: '', icon: 'tag', color };
    } else if (data.catEdit) {
      const { name, icon, color } = listCategories(type).find((c) => c.name === data.catEdit);
      state.categoryEdit = { original: name, name, icon, color };
    } else if (data.catToggle || data.catDelete) {
      const isHidden = listCategories(type).some((c) => c.name === data.catToggle && c.hidden);
      const res = data.catDelete
        ? await deleteCategory(type, data.catDelete)
        : await setCategoryHidden(type, data.catToggle, !isHidden);
      if (destroyed) return;
      if (!res.ok) {
        ctx?.showToast?.(res.error, 'error');
        return;
      }
      state.categoryEdit = null;
      await loadData();
    } else {
      return; // the submit button is handled by handleSubmit
    }
    render();
    if (state.categoryEdit !== edited) guardModal();
    if (data.catAdd || data.catEdit) container.querySelector('#exp-cat-name')?.focus();
    else if (edited && !state.categoryEdit) focusCategoryRow(edited.original);
  }

  async function handleDelete(id) {
    const deletedItem = state.expenses.find((e) => e.id === id);
    if (!deletedItem) return;
    await deleteExpense(deletedItem.id);
    if (destroyed) return;
    clearUndo();
    state.deletedItem = deletedItem;
    undoTimer = setTimeout(clearUndo, UNDO_MS);
    await loadData();
    if (!state.modal) render();
  }

  async function handleUndo() {
    const { deletedItem } = state;
    clearUndo();
    if (!deletedItem) return;
    const res = await restoreExpense(deletedItem);
    if (destroyed) return;
    await loadData();
    if (!state.modal) render();
    ctx?.showToast?.(res.ok ? 'Đã khôi phục giao dịch.' : res.error, res.ok ? 'success' : 'error');
  }

  async function handleClick(ev) {
    const target = ev.target.closest('button');
    if (!target) return;
    const data = target.dataset;

    if (data.closeModal) return closeModal();
    if (data.draftType || data.dateStep || data.amountChip || data.category) return handleDraftClick(target);
    if (target.id === 'btn-open-categories') {
      state.categoryType = state.entry.type;
      return openModal('categories', '[data-cat-add]');
    }
    if (state.modal === 'categories') return handleCategoryClick(data);
    if (data.editId) return openEditModal(data.editId);
    if (data.delId) return handleDelete(data.delId);
    if (data.undoDelete) return handleUndo();
    if (target.id === 'btn-open-budget') return openBudgetModal('monthly');
    if (data.budgetTarget) return openBudgetModal(data.budgetTarget, data.budgetCat);

    if (data.tabKey) {
      if (data.month) setMonth(data.month);
      state.tab = data.tabKey;
    } else if (data.monthStep) {
      setMonth(shiftMonth(state.selectedMonth, Number(data.monthStep)));
      state.search = '';
    } else if (data.calDate) {
      setMonth(data.calDate.slice(0, 7));
      state.calendarDate = data.calDate;
      state.search = '';
      render();
      revealSelectedDay();
      return;
    } else if (data.ledgerScope) {
      state.calendarOnlyDay = data.ledgerScope === 'day';
    } else if (data.addDate) {
      state.entry.date = data.addDate;
      state.tab = 'entry';
      render();
      container.querySelector('#exp-amount')?.focus();
      return;
    } else if (data.reportScope) {
      state.reportScope = data.reportScope;
    } else if (data.reportType) {
      state.reportType = data.reportType;
      state.reportCategory = null;
    } else if (data.reportCategory) {
      state.reportCategory = state.reportCategory === data.reportCategory ? null : data.reportCategory;
    } else {
      return;
    }
    render();
  }

  // mousedown rather than click: a text selection dragged out of the dialog must not close it
  function handleMouseDown(ev) {
    if (ev.target.dataset.modalBackdrop === '1') requestClose();
  }

  function handleBeforeInput(ev) {
    textBeforeInput = ev.target.value;
  }

  function handleInput(ev) {
    const el = ev.target;
    // Only the list is replaced, so typing Vietnamese (IME composition) is never interrupted
    if (el.id === 'exp-search') {
      state.search = el.value;
      container.querySelector('.exp-cal-layout')?.classList.toggle('searching', Boolean(searchKey(state.search)));
      const ledger = container.querySelector('#exp-ledger');
      if (ledger) ledger.innerHTML = renderLedger(buildMonthCalendar(state.expenses, state.selectedMonth));
      return;
    }

    if (el.id === 'exp-cat-name') {
      state.categoryEdit.name = el.value;
      return;
    }

    if (el.dataset.limit) {
      if (!ev.isComposing) formatAmountField(el, ev, textBeforeInput);
      return;
    }

    const form = el.closest('#exp-form, #exp-edit-form');
    if (!form) return;
    const draft = draftFor(el);
    if (el.name === 'amount') {
      if (!ev.isComposing) formatAmountField(el, ev, textBeforeInput);
      draft.amount = el.value;
    } else if (el.name === 'note') {
      draft.note = el.value;
    } else if (el.name === 'date' && isValidDateStr(el.value) && el.value >= MIN_YEAR) {
      // The native input is kept: replacing it would interrupt typing day/month/year
      draft.date = el.value;
      form.querySelector('[data-date-text]').textContent = formatFullDate(draft.date);
      if (draft !== state.entry) return;
      container.querySelector('#exp-top').innerHTML = renderTop();
      container.querySelector('#exp-entry-side').innerHTML = renderEntrySide();
    }
  }

  /** Writes a finished amount in full ("1tr2" becomes "1.200.000"), so the user sees what will be saved. */
  function handleFocusOut(ev) {
    const el = ev.target;
    const isAmount = el.name === 'amount';
    if (!isAmount && !el.dataset.limit) return;
    // Also fires when render() replaces the field, or when the user switches windows and will go on typing here
    if (isRendering || el === document.activeElement) return;
    // Right after saving, the draft is already empty while the field still shows the saved amount
    if (isAmount && draftFor(el).amount !== el.value) return;
    const amount = parseVndInput(el.value);
    if (amount === null) return;
    el.value = formatNumber(amount);
    if (isAmount) draftFor(el).amount = el.value;
  }

  function handleChange(ev) {
    const el = ev.target;
    if (el.id !== 'exp-month-picker' || !el.value || el.value < MIN_YEAR) return;
    setMonth(el.value);
    state.search = '';
    render();
  }

  function showFormError(formId, message) {
    const errEl = container.querySelector(`#${formId} .exp-form-error`);
    if (!errEl) return;
    errEl.textContent = message;
    errEl.hidden = false;
    errEl.scrollIntoView({ block: 'nearest' });
  }

  /** Runs one save at a time; returns null unless it succeeded. */
  async function saveForm(form, action) {
    if (state.saving) return null;
    const submitBtn = form.querySelector('[type="submit"]');
    let res;
    state.saving = true;
    submitBtn.disabled = true;
    try {
      res = await action();
    } catch (err) {
      console.error('[expenses] save failed:', err);
      res = { ok: false, error: 'Không lưu được dữ liệu. Vui lòng thử lại.' };
    } finally {
      state.saving = false;
      if (!res?.ok) submitBtn.disabled = false;
    }
    if (destroyed) return null;
    if (!res.ok) {
      showFormError(form.id, res.error);
      return null;
    }
    return res;
  }

  async function submitTransaction(form) {
    const isEdit = form.id === 'exp-edit-form';
    const draft = isEdit ? state.edit : state.entry;
    const amount = parseVndInput(draft.amount);
    if (amount === null) {
      showFormError(form.id, 'Số tiền không hợp lệ. Vui lòng nhập số nguyên dương VNĐ (VD: 45000, 45k, 1tr2 hoặc 1tr250).');
      form.querySelector('[name="amount"]')?.focus();
      return;
    }
    const payload = {
      type: draft.type,
      amount,
      category: draft.category[draft.type],
      date: draft.date,
      note: draft.note,
    };
    const res = await saveForm(form, async () => {
      if (isEdit) return updateExpense(draft.id, payload);
      const saved = await addExpense(payload);
      // Reset right after storing: neither a refresh nor leaving the page may bring the saved amount back
      if (saved.ok) {
        draft.amount = '';
        draft.note = '';
      }
      return saved;
    });
    if (!res) return;

    if (isEdit) {
      await loadData();
      closeModal();
      ctx?.showToast?.('Đã cập nhật giao dịch.', 'success');
      return;
    }
    setMonth(payload.date.slice(0, 7));
    await loadData();
    if (state.modal) return;
    render();
    container.querySelector('#exp-amount')?.focus({ preventScroll: true });
    ctx?.showToast?.('Đã lưu giao dịch thành công.', 'success');
  }

  async function submitCategory(form) {
    const type = state.categoryType;
    const { original, ...draft } = state.categoryEdit;
    // Read before saving: the refresh that follows already drops a name that is gone
    const isSelected = state.entry.category[type] === original;
    const res = await saveForm(form, () => saveCategory(type, original, draft));
    if (!res) return;
    // A transaction waiting for "Hoàn tác" may still carry the old name
    clearUndo();
    // A new category is selected right away; a renamed one stays selected
    if (!original || isSelected) state.entry.category[type] = res.name;
    if (state.reportCategory === original) state.reportCategory = null;
    state.categoryEdit = null;
    await loadData();
    render();
    guardModal();
    focusCategoryRow(res.name);
    ctx?.showToast?.(original ? 'Đã cập nhật danh mục.' : `Đã thêm danh mục "${res.name}".`, 'success');
  }

  async function submitBudget(form) {
    const invalid = [...form.querySelectorAll('[data-limit]')].find((el) => parseLimitInput(el.value) === null);
    if (invalid) {
      showFormError(form.id, `Hạn mức ${invalid.dataset.limit} không hợp lệ. Nhập số nguyên VNĐ (VD: 1.500.000, 500k hoặc 1tr2) hoặc để trống.`);
      invalid.focus({ preventScroll: true });
      return;
    }
    const fd = new FormData(form);
    const categoryLimits = {};
    for (const inp of form.querySelectorAll('[data-cat-limit]')) {
      const val = parseLimitInput(inp.value);
      if (val > 0) categoryLimits[inp.dataset.catLimit] = val;
    }
    const res = await saveForm(form, () => saveBudget({
      dailyLimitVnd: parseLimitInput(form.querySelector('#b-daily').value),
      monthlyLimitVnd: parseLimitInput(form.querySelector('#b-monthly').value),
      warnThresholdPct: clamp(Math.round(Number(fd.get('warnThresholdPct')) || 80), 10, 100),
      categoryLimits,
    }));
    if (!res) return;
    await loadData();
    closeModal();
    ctx?.showToast?.('Đã cập nhật ngân sách.', 'success');
  }

  async function handleSubmit(ev) {
    const form = ev.target;
    ev.preventDefault();
    if (form.id === 'budget-form') await submitBudget(form);
    else if (form.id === 'exp-cat-form') await submitCategory(form);
    else if (form.id === 'exp-form' || form.id === 'exp-edit-form') await submitTransaction(form);
  }

  function handleKeydown(ev) {
    if (ev.key === 'Escape' && !ev.repeat) requestClose({ byEscape: true });
  }

  container.addEventListener('click', handleClick);
  container.addEventListener('mousedown', handleMouseDown);
  container.addEventListener('change', handleChange);
  container.addEventListener('beforeinput', handleBeforeInput);
  container.addEventListener('input', handleInput);
  container.addEventListener('focusout', handleFocusOut);
  container.addEventListener('submit', handleSubmit);
  document.addEventListener('keydown', handleKeydown);

  await loadData();
  render();

  dayTimer = setInterval(checkDayRollover, DAY_CHECK_MS);
  document.addEventListener('visibilitychange', checkDayRollover);

  return {
    refresh: async () => {
      if (destroyed) return;
      await loadData();
      if (!state.modal && !state.saving) render();
    },
    addNew: () => {
      if (state.tab !== 'entry') {
        state.tab = 'entry';
        render();
      }
      const amountEl = container.querySelector('#exp-amount');
      amountEl.focus();
      // A newly drawn field starts with the caret in front of the text already typed
      amountEl.setSelectionRange(amountEl.value.length, amountEl.value.length);
    },
    canLeave: () => !state.modal || canClose(),
    unmount: () => {
      destroyed = true;
      clearUndo();
      clearInterval(dayTimer);
      document.removeEventListener('visibilitychange', checkDayRollover);
      container.removeEventListener('click', handleClick);
      container.removeEventListener('mousedown', handleMouseDown);
      container.removeEventListener('change', handleChange);
      container.removeEventListener('beforeinput', handleBeforeInput);
      container.removeEventListener('input', handleInput);
      container.removeEventListener('focusout', handleFocusOut);
      container.removeEventListener('submit', handleSubmit);
      document.removeEventListener('keydown', handleKeydown);
    },
  };
}
