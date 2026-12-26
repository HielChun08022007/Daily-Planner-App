import { EXPENSE_CATEGORIES, STORAGE_KEYS } from '../../shared/constants.js';
import { addDays, getIsoWeekday, getMonthStr, getWeekStartStr, isValidDateStr, toDateStr } from '../../shared/date-utils.js';
import { parseVndInput } from '../../shared/format-utils.js';
import { generateId, sanitizeBudget, sanitizeExpense } from '../../shared/schema.js';
import { getKey, setKey, setMany, updateKey } from '../../shared/storage.js';
import {
  getCategoryMeta,
  INCOME_ONLY_CATEGORIES,
  listCategories,
  PRIMARY_EXPENSE_CATEGORIES,
  PRIMARY_INCOME_CATEGORIES,
} from './expense-categories.js';

export const EXPENSE_TYPE_CATEGORIES = Object.freeze([
  ...new Set([...PRIMARY_EXPENSE_CATEGORIES, 'Di chuyển', 'Học tập', 'Hóa đơn']),
]);
export const INCOME_TYPE_CATEGORIES = PRIMARY_INCOME_CATEGORIES;

export async function listExpenses() {
  const items = await getKey(STORAGE_KEYS.EXPENSES);
  return [...items].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

export async function getBudget() {
  return getKey(STORAGE_KEYS.BUDGET);
}

export async function saveBudget(patch) {
  const current = await getBudget();
  const next = sanitizeBudget({ ...current, ...patch });
  await setKey(STORAGE_KEYS.BUDGET, next);
  return { ok: true, budget: next };
}

/* ---------- Categories ---------- */

function sameName(a, b) {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Adds a category (`original` null) or changes an existing one.
 * A new name is carried over to its transactions and its limit in the same write.
 */
export async function saveCategory(type, original, { name: rawName, icon, color }) {
  const name = String(rawName || '').trim().replace(/\s+/g, ' ').normalize('NFC');
  if (!name) return { ok: false, error: 'Hãy nhập tên danh mục.' };
  if (type === 'expense' && INCOME_ONLY_CATEGORIES.some((c) => sameName(c, name))) {
    return { ok: false, error: `"${name}" là tên dành cho Thu nhập. Hãy chọn tên khác.` };
  }

  let result = { ok: true, name };
  await updateKey(STORAGE_KEYS.EXPENSES, async (expenses) => {
    const fail = (error) => {
      result = { ok: false, error };
    };
    const budget = await getBudget();
    const list = listCategories(type, budget.categories);
    const twin = list.find((c) => c.name !== original && sameName(c.name, name));
    if (twin) {
      return fail(twin.hidden
        ? `Danh mục "${twin.name}" đang ẩn. Bấm Hiện ở danh sách để dùng lại.`
        : `Đã có danh mục "${twin.name}".`);
    }
    if (original !== null && !list.some((c) => c.name === original)) {
      return fail('Không tìm thấy danh mục cần sửa.');
    }
    const isRenamed = original !== null && name !== original;
    // Merging two groups of transactions could not be undone
    if (isRenamed && expenses.some((e) => e.type === type && e.category === name)) {
      return fail(`Đã có giao dịch mang tên "${name}". Hãy chọn tên khác.`);
    }

    const nextList = original === null
      ? [...list, { name, icon, color, hidden: false }]
      : list.map((c) => (c.name === original ? { ...c, name, icon, color } : c));
    const nextBudget = { ...budget, categories: { ...budget.categories, [type]: nextList } };
    const entries = { [STORAGE_KEYS.BUDGET]: nextBudget };
    if (isRenamed) {
      entries[STORAGE_KEYS.EXPENSES] = expenses.map((e) => (
        e.type === type && e.category === original ? { ...e, category: name } : e
      ));
      const { [original]: limit, ...otherLimits } = budget.categoryLimits;
      if (type === 'expense' && Number(limit) > 0) {
        nextBudget.categoryLimits = { ...otherLimits, [name]: limit };
      }
    }
    await setMany(entries);
    return undefined;
  });
  return result;
}

/** `change(list, budget)` returns the new list; refused when nothing would stay visible. */
async function changeCategoryList(type, change) {
  let result = { ok: true };
  await updateKey(STORAGE_KEYS.BUDGET, (budget) => {
    const list = change(listCategories(type, budget.categories), budget);
    if (!list.some((c) => !c.hidden)) {
      result = { ok: false, error: 'Cần giữ ít nhất một danh mục đang hiện.' };
      return undefined;
    }
    return { ...budget, categories: { ...budget.categories, [type]: list } };
  });
  return result;
}

/** A hidden category is only left out of the pickers: its transactions, icon and limit stay. */
export function setCategoryHidden(type, name, hidden) {
  return changeCategoryList(type, (list) => list.map((c) => (c.name === name ? { ...c, hidden } : c)));
}

export async function deleteCategory(type, name) {
  const expenses = await getKey(STORAGE_KEYS.EXPENSES);
  if (expenses.some((e) => e.type === type && e.category === name)) {
    return { ok: false, error: 'Danh mục này đã có giao dịch, bạn chỉ có thể ẩn.' };
  }
  return changeCategoryList(type, (list, budget) => {
    if (type === 'expense') delete budget.categoryLimits[name];
    return list.filter((c) => c.name !== name);
  });
}

function validateExpensePayload(payload) {
  const amount = parseVndInput(payload?.amount);
  if (amount === null) {
    return { ok: false, error: 'Số tiền phải là số nguyên dương VNĐ (ví dụ: 45000, 45k, 1tr2 hoặc 1tr250).' };
  }
  const type = payload?.type === 'income' ? 'income' : 'expense';
  const category = typeof payload?.category === 'string' && payload.category.trim()
    ? payload.category.trim()
    : (type === 'income' ? 'Thu nhập' : 'Khác');
  if (type === 'expense' && INCOME_ONLY_CATEGORIES.includes(category)) {
    return { ok: false, error: `Không thể chọn danh mục "${category}" cho khoản Chi tiêu.` };
  }
  const date = isValidDateStr(payload?.date) ? payload.date.trim() : toDateStr(new Date());
  const note = typeof payload?.note === 'string' ? payload.note.trim() : '';
  return { ok: true, value: { type, amount, category, date, note } };
}

export async function addExpense(payload) {
  const check = validateExpensePayload(payload);
  if (!check.ok) return check;
  const item = sanitizeExpense({
    id: generateId('e'),
    ...check.value,
    createdAt: Date.now(),
  });
  await updateKey(STORAGE_KEYS.EXPENSES, (list) => [item, ...list]);
  return { ok: true, item };
}

export async function updateExpense(id, patch) {
  const check = validateExpensePayload(patch);
  if (!check.ok) return check;
  let updatedItem = null;
  await updateKey(STORAGE_KEYS.EXPENSES, (list) =>
    list.map((item) => {
      if (item.id !== id) return item;
      updatedItem = sanitizeExpense({ ...item, ...check.value, id: item.id, createdAt: item.createdAt });
      return updatedItem;
    })
  );
  if (!updatedItem) return { ok: false, error: 'Không tìm thấy khoản thu/chi cần sửa.' };
  return { ok: true, item: updatedItem };
}

export async function deleteExpense(id) {
  await updateKey(STORAGE_KEYS.EXPENSES, (list) => list.filter((item) => item.id !== id));
  return { ok: true };
}

/** Khôi phục giao dịch vừa xóa (giữ nguyên id/createdAt); bỏ qua nếu id đã tồn tại. */
export async function restoreExpense(item) {
  const restored = sanitizeExpense(item);
  if (!restored) return { ok: false, error: 'Không thể khôi phục giao dịch này.' };
  await updateKey(STORAGE_KEYS.EXPENSES, (list) =>
    list.some((e) => e.id === restored.id) ? undefined : [restored, ...list]
  );
  return { ok: true, item: restored };
}

function resolveBudgetStatus(pct, limit, warnThresholdPct) {
  if (!limit || limit <= 0) return 'ok';
  if (pct > 100) return 'danger';
  if (pct >= warnThresholdPct) return 'warning';
  return 'ok';
}

function getDaysInMonth(monthStr) {
  const match = /^(\d{4})-(\d{2})$/.exec(monthStr || '');
  if (!match) return 30;
  return new Date(Number(match[1]), Number(match[2]), 0).getDate();
}

function resolveMonthStr(monthStr) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(monthStr || '') ? monthStr : getMonthStr(new Date());
}

function addToCategory(totals, item) {
  const entry = totals.get(item.category) || { amount: 0, count: 0 };
  entry.amount += item.amount;
  entry.count += 1;
  totals.set(item.category, entry);
}

/** Category totals as `{ category, amount, count, pct, pctExact, color }`, largest amount first. */
function toCategoryBreakdown(totals, total, type) {
  return Array.from(totals.entries())
    .map(([category, { amount, count }]) => ({
      category,
      amount,
      count,
      pct: total > 0 ? Math.round((amount / total) * 100) : 0,
      pctExact: total > 0 ? Math.round((amount / total) * 1000) / 10 : 0,
      color: getCategoryMeta(category, type).color,
    }))
    .sort((a, b) => b.amount - a.amount);
}

export function computeExpenseSummary(expenses = [], budget = {}, opts = {}) {
  const dateStr = isValidDateStr(opts.dateStr) ? opts.dateStr : toDateStr(new Date());
  const monthStr = /^\d{4}-\d{2}$/.test(opts.monthStr || '') ? opts.monthStr : getMonthStr(new Date());
  const warnThresholdPct = Number(budget.warnThresholdPct) || 80;
  const dailyLimitVnd = Number(budget.dailyLimitVnd) || 0;
  const monthlyLimitVnd = Number(budget.monthlyLimitVnd) || 0;
  const categoryLimits = budget.categoryLimits && typeof budget.categoryLimits === 'object' ? budget.categoryLimits : {};

  let todaySpent = 0;
  let todayIncome = 0;
  let monthSpent = 0;
  let monthIncome = 0;

  const categoryTotals = new Map();
  const incomeTotals = new Map();
  const daysCount = getDaysInMonth(monthStr);
  const dailySeries = Array.from({ length: daysCount }, (_, i) => {
    const day = i + 1;
    return {
      day,
      dateStr: `${monthStr}-${String(day).padStart(2, '0')}`,
      expense: 0,
      income: 0,
    };
  });

  for (const item of expenses) {
    if (!item || typeof item.amount !== 'number') continue;
    if (item.date === dateStr) {
      if (item.type === 'expense') todaySpent += item.amount;
      else todayIncome += item.amount;
    }
    if (typeof item.date === 'string' && item.date.startsWith(monthStr)) {
      const dayNum = Number(item.date.slice(8, 10));
      if (item.type === 'expense') {
        monthSpent += item.amount;
        addToCategory(categoryTotals, item);
        if (dayNum >= 1 && dayNum <= daysCount) dailySeries[dayNum - 1].expense += item.amount;
      } else {
        monthIncome += item.amount;
        addToCategory(incomeTotals, item);
        if (dayNum >= 1 && dayNum <= daysCount) dailySeries[dayNum - 1].income += item.amount;
      }
    }
  }

  const dailyPct = dailyLimitVnd > 0 ? Math.round((todaySpent / dailyLimitVnd) * 100) : 0;
  const monthlyPct = monthlyLimitVnd > 0 ? Math.round((monthSpent / monthlyLimitVnd) * 100) : 0;
  const dailyStatus = resolveBudgetStatus(dailyPct, dailyLimitVnd, warnThresholdPct);
  const monthlyStatus = resolveBudgetStatus(monthlyPct, monthlyLimitVnd, warnThresholdPct);

  const byCategory = toCategoryBreakdown(categoryTotals, monthSpent, 'expense').map((entry) => {
    const limit = Number(categoryLimits[entry.category]) || 0;
    const limitPct = limit > 0 ? Math.round((entry.amount / limit) * 100) : 0;
    const status = resolveBudgetStatus(limitPct, limit, warnThresholdPct);
    return { ...entry, limit, limitPct, status };
  });

  return {
    dateStr,
    monthStr,
    warnThresholdPct,
    todaySpent,
    todayIncome,
    todayNet: todayIncome - todaySpent,
    dailyLimitVnd,
    dailyPct,
    dailyStatus,
    monthSpent,
    monthIncome,
    monthBalance: monthIncome - monthSpent,
    monthlyLimitVnd,
    monthRemainingBudget: monthlyLimitVnd > 0 ? monthlyLimitVnd - monthSpent : 0,
    monthlyPct,
    monthlyStatus,
    byCategory,
    incomeByCategory: toCategoryBreakdown(incomeTotals, monthIncome, 'income'),
    dailySeries,
  };
}

/** Income/expense report for one month or one year; `monthlySeries` is empty for the month scope. */
export function computeReportSummary(expenses = [], { scope = 'month', monthStr, yearStr } = {}) {
  const isYear = scope === 'year';
  const month = resolveMonthStr(monthStr);
  const year = /^\d{4}$/.test(yearStr || '') ? String(yearStr) : month.slice(0, 4);
  const periodKey = isYear ? year : month;

  let periodLabel = `${year} (01/01 - 31/12)`;
  if (!isYear) {
    const [yyyy, mm] = month.split('-');
    const lastDay = String(getDaysInMonth(month)).padStart(2, '0');
    periodLabel = `${mm}/${yyyy} (01/${mm} - ${lastDay}/${mm})`;
  }

  const monthlySeries = isYear
    ? Array.from({ length: 12 }, (_, i) => {
      const mm = String(i + 1).padStart(2, '0');
      return { month: mm, monthStr: `${year}-${mm}`, expense: 0, income: 0, net: 0 };
    })
    : [];

  let totalSpent = 0;
  let totalIncome = 0;
  const expenseTotals = new Map();
  const incomeTotals = new Map();

  for (const item of expenses) {
    if (!item || typeof item.amount !== 'number') continue;
    if (typeof item.date !== 'string' || !item.date.startsWith(`${periodKey}-`)) continue;
    const isExpense = item.type === 'expense';
    if (isExpense) totalSpent += item.amount;
    else totalIncome += item.amount;
    addToCategory(isExpense ? expenseTotals : incomeTotals, item);

    const bucket = monthlySeries[Number(item.date.slice(5, 7)) - 1];
    if (bucket) {
      bucket[isExpense ? 'expense' : 'income'] += item.amount;
      bucket.net = bucket.income - bucket.expense;
    }
  }

  return {
    scope: isYear ? 'year' : 'month',
    periodKey,
    periodLabel,
    totalSpent,
    totalIncome,
    netBalance: totalIncome - totalSpent,
    expenseByCategory: toCategoryBreakdown(expenseTotals, totalSpent, 'expense'),
    incomeByCategory: toCategoryBreakdown(incomeTotals, totalIncome, 'income'),
    monthlySeries,
  };
}

/**
 * Monday-first calendar grid for a month. Cells outside the month carry their own day totals,
 * but only days inside it count towards the month totals and `groupedDays`.
 */
export function buildMonthCalendar(expenses = [], monthStr) {
  const month = resolveMonthStr(monthStr);
  const firstDay = `${month}-01`;
  const gridStart = getWeekStartStr(firstDay);
  const usedCells = getIsoWeekday(firstDay) - 1 + getDaysInMonth(month);
  // A 28-day February starting on Monday fills only 4 weeks: keep at least 5 rows.
  const cellCount = Math.max(35, Math.ceil(usedCells / 7) * 7);

  const itemsByDate = new Map();
  for (const item of expenses) {
    if (!item || typeof item.amount !== 'number') continue;
    if (!itemsByDate.has(item.date)) itemsByDate.set(item.date, []);
    itemsByDate.get(item.date).push(item);
  }

  let monthIncome = 0;
  let monthExpense = 0;
  const groupedDays = [];

  const cells = Array.from({ length: cellCount }, (_, i) => {
    const dateStr = addDays(gridStart, i);
    const inMonth = dateStr.startsWith(`${month}-`);
    const isoWeekday = (i % 7) + 1;
    const items = itemsByDate.get(dateStr) || [];
    let income = 0;
    let expense = 0;
    for (const item of items) {
      if (item.type === 'expense') expense += item.amount;
      else income += item.amount;
    }
    const net = income - expense;

    if (inMonth && items.length > 0) {
      monthIncome += income;
      monthExpense += expense;
      groupedDays.push({
        dateStr,
        isoWeekday,
        dayIncome: income,
        dayExpense: expense,
        dayNet: net,
        items: [...items].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
      });
    }
    return { dateStr, dayNum: Number(dateStr.slice(8, 10)), inMonth, isoWeekday, income, expense, net, count: items.length };
  });

  return {
    monthStr: month,
    cells,
    monthIncome,
    monthExpense,
    monthNet: monthIncome - monthExpense,
    groupedDays: groupedDays.reverse(),
  };
}

export function getExpenseCategories() {
  return [...EXPENSE_CATEGORIES];
}
