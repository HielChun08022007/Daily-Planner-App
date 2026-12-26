import { BACKUP_KEYS, EXPENSE_CATEGORIES, PRIORITY_LABELS, STORAGE_KEYS } from '../shared/constants.js';
import {
  addDays,
  formatCountdown,
  formatViDate,
  formatViDateTime,
  getIsoWeekday,
  parseLocalDateTime,
  toDateStr,
  toTimeStr,
} from '../shared/date-utils.js';
import { escapeHtml, formatVnd, parseVndInput } from '../shared/format-utils.js';
import { sanitizeExpense, sanitizeTask } from '../shared/schema.js';
import { getAll, openOrFocusDashboard, subscribe, updateKey } from '../shared/storage.js';

const MAX_TASKS = 4;
const TICK_MS = 20000;
const INCOME_CATEGORY = 'Thu nhập';
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

/* ---------- Derived data ---------- */

function getScheduleStatus(schedule, now) {
  const today = toDateStr(now);
  const at = (time) => parseLocalDateTime(`${today}T${time}`).getTime();
  const todayItems = (schedule?.items || [])
    .filter((it) => it.dayOfWeek === getIsoWeekday(now))
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  const active = todayItems.filter((it) => it.active);
  const nowMs = now.getTime();
  const current = active.find((it) => at(it.startTime) <= nowMs && nowMs < at(it.endTime)) || null;
  const next = active.find((it) => at(it.startTime) > nowMs) || null;
  return { todayItems, active, current, next, diffMs: next ? at(next.startTime) - nowMs : null };
}

// Each checklist item counts as one unit; a plan without a checklist counts as one unit.
function getPlanProgress(plans, today) {
  let done = 0;
  let total = 0;
  for (const plan of plans) {
    if (plan.scope !== 'day' || plan.targetDate !== today) continue;
    const units = plan.checklist.length || 1;
    total += units;
    if (plan.status === 'done') done += units;
    else done += plan.checklist.filter((c) => c.done).length;
  }
  return { done, total, pct: total > 0 ? Math.round((done / total) * 100) : 0 };
}

function isPending(task, today) {
  return task.kind === 'daily_habit' ? task.lastCompletedDate !== today : task.status !== 'done';
}

function getUrgentTasks(tasks, now) {
  const today = toDateStr(now);
  const isWeekend = getIsoWeekday(now) > 5;
  const rows = [];
  for (const task of tasks) {
    if (!isPending(task, today)) continue;
    if (task.kind === 'daily_habit') {
      if (task.repeat === 'weekdays' && isWeekend) continue;
      rows.push({ task, overdue: false, sortKey: `${today}T${task.dailyTime || '23:59'}`, when: task.dailyTime || 'Hằng ngày' });
      continue;
    }
    const due = task.dueAt ? parseLocalDateTime(task.dueAt) : null;
    if (!due) continue;
    const overdue = due.getTime() < now.getTime();
    const isToday = task.dueAt.startsWith(today);
    if (!overdue && !isToday) continue;
    rows.push({ task, overdue, sortKey: task.dueAt, when: isToday ? toTimeStr(due) : formatViDateTime(task.dueAt) });
  }
  return rows.sort(
    (a, b) =>
      Number(b.overdue) - Number(a.overdue) ||
      PRIORITY_RANK[a.task.priority] - PRIORITY_RANK[b.task.priority] ||
      a.sortKey.localeCompare(b.sortKey)
  );
}

/* ---------- Section templates ---------- */

function scheduleHtml(schedule, now) {
  const { todayItems, active, current, next, diffMs } = getScheduleStatus(schedule, now);
  const name = (it) => escapeHtml(it.room ? `${it.subject} (${it.room})` : it.subject);
  const countdown = next ? formatCountdown(Math.ceil(diffMs / 60000) * 60000) : '';

  if (current) {
    const after = next ? ` · Tiếp theo ${next.startTime}: ${name(next)}` : '';
    return `
      <div class="pop-class is-current">
        <div class="pop-class-main">Đang diễn ra — ${name(current)}</div>
        <div class="pop-sub">${current.startTime}–${current.endTime}${after}</div>
      </div>`;
  }
  if (next) {
    return `
      <div class="pop-class is-next">
        <div class="pop-class-main">Còn ${countdown} — ${name(next)}</div>
        <div class="pop-sub">${next.startTime}–${next.endTime}${next.note ? ` · ${escapeHtml(next.note)}` : ''}</div>
      </div>`;
  }
  let message = 'Hôm nay không có lịch học.';
  if (active.length > 0) message = 'Đã hết lịch học hôm nay.';
  else if (todayItems.length > 0) message = `${todayItems.length} môn hôm nay đang tắt nhắc.`;
  return `<div class="pop-calm">${message}</div>`;
}

function progressHtml({ pct, tone = '', label }) {
  return `
    <div class="progress-bar" role="progressbar" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, pct)}">
      <div class="progress-fill ${tone}" style="width:${Math.min(100, pct)}%"></div>
    </div>`;
}

function planHtml(plans, today) {
  const { done, total, pct } = getPlanProgress(plans, today);
  if (total === 0) return '<div class="pop-sub">Chưa có kế hoạch cho hôm nay.</div>';
  return `
    <div class="pop-line">
      <span class="pop-sub">Kế hoạch ngày</span>
      <span class="pop-value tabular-nums">${done}/${total} hoàn thành · ${pct}%</span>
    </div>
    ${progressHtml({ pct, tone: done === total ? 'success' : '', label: 'Tiến độ kế hoạch ngày' })}`;
}

function tasksHtml(rows, pendingCount) {
  if (rows.length === 0) {
    const rest = pendingCount > 0 ? ` Còn ${pendingCount} việc khác đang chờ.` : '';
    return `<div class="pop-calm">Không có việc nào cần xử lý hôm nay.${rest}</div>`;
  }
  const items = rows.slice(0, MAX_TASKS).map(({ task, overdue, when }) => `
    <li>
      <label class="pop-task">
        <input type="checkbox" data-task-id="${escapeHtml(task.id)}" />
        <span class="pop-prio is-${task.priority}" title="Ưu tiên: ${PRIORITY_LABELS[task.priority]}"></span>
        <span class="pop-task-title" title="${escapeHtml(task.title)}">${escapeHtml(task.title)}</span>
        <span class="pop-task-when tabular-nums ${overdue ? 'is-overdue' : ''}">${overdue ? 'Quá hạn ' : ''}${when}</span>
      </label>
    </li>`);
  return `<ul class="pop-tasks">${items.join('')}</ul>`;
}

function spendingHtml(expenses, budget, today) {
  const spent = expenses.reduce((sum, e) => (e.type === 'expense' && e.date === today ? sum + e.amount : sum), 0);
  const limit = budget.dailyLimitVnd;
  if (limit <= 0) {
    return `
      <div class="pop-line">
        <span class="pop-value tabular-nums">${formatVnd(spent)}</span>
        <span class="pop-sub">Chưa đặt hạn mức ngày</span>
      </div>`;
  }
  const ratio = (spent / limit) * 100;
  let tone = '';
  if (ratio > 100) tone = 'danger';
  else if (ratio >= budget.warnThresholdPct) tone = 'warning';
  const remain = spent > limit ? `Vượt ${formatVnd(spent - limit)}` : `Còn ${formatVnd(limit - spent)}`;
  return `
    <div class="pop-line">
      <span class="pop-value tabular-nums">${formatVnd(spent)} <span class="pop-sub">/ ${formatVnd(limit)}</span></span>
      <span class="pop-remain tabular-nums ${tone}">${remain}</span>
    </div>
    ${progressHtml({ pct: Math.round(ratio), tone, label: 'Chi tiêu so với hạn mức ngày' })}`;
}

function shellHtml() {
  const categories = EXPENSE_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  return `
    <header class="pop-header">
      <div class="pop-heading">
        <span class="pop-date" data-role="date"></span>
        <span class="badge" data-role="pending"></span>
      </div>
      <button type="button" class="btn btn-sm" data-open="#tasks">Mở Dashboard</button>
    </header>

    <main class="pop-main">
      <button type="button" class="pop-block pop-block-link" data-open="#schedule">
        <span class="pop-title">Lịch học hôm nay</span>
        <div data-role="schedule"></div>
      </button>
      <section class="pop-block">
        <h2 class="pop-title">Việc hôm nay &amp; Tiến độ</h2>
        <div data-role="plan"></div>
        <div data-role="tasks"></div>
      </section>
      <section class="pop-block">
        <h2 class="pop-title">Chi tiêu hôm nay</h2>
        <div data-role="spending"></div>
      </section>
    </main>

    <div class="pop-toast" data-role="toast" role="status" aria-live="polite"></div>

    <footer class="pop-footer">
      <div class="pop-tabs" role="group" aria-label="Thêm nhanh">
        <button type="button" class="pill-btn active" data-tab="task" aria-pressed="true">+ Nhắc việc</button>
        <button type="button" class="pill-btn" data-tab="expense" aria-pressed="false">+ Thu/Chi</button>
      </div>
      <form class="pop-form" data-form="task" novalidate>
        <input class="input" name="title" maxlength="200" autocomplete="off" placeholder="Cần nhắc việc gì?" aria-label="Nội dung nhắc việc" />
        <div class="pop-form-row">
          <select class="select" name="day" aria-label="Ngày">
            <option value="0">Hôm nay</option>
            <option value="1">Ngày mai</option>
          </select>
          <input class="input" type="time" name="time" aria-label="Giờ" />
          <button type="submit" class="btn btn-primary">Lưu</button>
        </div>
      </form>
      <form class="pop-form" data-form="expense" novalidate hidden>
        <div class="pop-form-row">
          <input class="input tabular-nums" name="amount" inputmode="numeric" autocomplete="off" placeholder="Số tiền (₫)" aria-label="Số tiền VNĐ" />
          <select class="select" name="category" aria-label="Danh mục">${categories}</select>
        </div>
        <div class="pop-form-row">
          <input class="input" name="note" maxlength="200" autocomplete="off" placeholder="Ghi chú ngắn" aria-label="Ghi chú" />
          <button type="submit" class="btn btn-primary">Lưu</button>
        </div>
      </form>
    </footer>`;
}

/* ---------- Controller ---------- */

export async function initPopup() {
  const root = document.getElementById('popup-root');
  if (!root) return;

  let data;
  try {
    data = await getAll();
  } catch (err) {
    console.error('[popup] load error:', err);
    root.innerHTML = '<div class="empty-state">Không đọc được dữ liệu. Hãy đóng và mở lại popup.</div>';
    return;
  }

  root.innerHTML = shellHtml();
  const role = (name) => root.querySelector(`[data-role="${name}"]`);
  const taskForm = root.querySelector('[data-form="task"]');
  const expenseForm = root.querySelector('[data-form="expense"]');
  const toastEl = role('toast');
  const lastHtml = new Map();
  let refreshSeq = 0;
  let toastTimer = null;

  // Skip identical markup so periodic refreshes never steal focus.
  function setSection(name, html) {
    if (lastHtml.get(name) === html) return;
    lastHtml.set(name, html);
    role(name).innerHTML = html;
  }

  function render() {
    const now = new Date();
    const today = toDateStr(now);
    const tasks = data[STORAGE_KEYS.TASKS];
    const pendingCount = tasks.filter((t) => isPending(t, today)).length;

    role('date').textContent = formatViDate(now);
    const pendingEl = role('pending');
    pendingEl.textContent = `${pendingCount} việc chờ`;
    pendingEl.className = `badge ${pendingCount > 0 ? 'badge-primary' : 'badge-neutral'}`;

    setSection('schedule', scheduleHtml(data[STORAGE_KEYS.SCHEDULE], now));
    setSection('plan', planHtml(data[STORAGE_KEYS.PLANS], today));
    setSection('tasks', tasksHtml(getUrgentTasks(tasks, now), pendingCount));
    setSection('spending', spendingHtml(data[STORAGE_KEYS.EXPENSES], data[STORAGE_KEYS.BUDGET], today));
  }

  async function refresh() {
    const seq = ++refreshSeq;
    try {
      const next = await getAll();
      if (seq !== refreshSeq) return;
      data = next;
      render();
    } catch (err) {
      console.error('[popup] refresh error:', err);
    }
  }

  function showToast(message, type = 'success', undo = null) {
    clearTimeout(toastTimer);
    toastEl.className = `pop-toast is-visible ${type}`;
    toastEl.textContent = message;
    if (undo) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Hoàn tác';
      btn.addEventListener('click', undo, { once: true });
      toastEl.appendChild(btn);
    }
    toastTimer = setTimeout(() => {
      toastEl.className = 'pop-toast';
      toastEl.textContent = '';
    }, undo ? 5000 : 2600);
  }

  /** Áp dụng patch cho một task; trả về các giá trị cũ của những trường đã đổi. */
  async function patchTask(id, makePatch) {
    let previous = null;
    await updateKey(STORAGE_KEYS.TASKS, (tasks) => {
      const task = tasks.find((t) => t.id === id);
      if (!task) return undefined;
      const patch = makePatch(task);
      previous = Object.fromEntries(Object.keys(patch).map((k) => [k, task[k]]));
      Object.assign(task, patch, { updatedAt: Date.now() });
      return tasks;
    });
    if (!previous) throw new Error('Không tìm thấy việc này.');
    await refresh();
    return previous;
  }

  async function completeTask(checkbox) {
    const id = checkbox.dataset.taskId;
    checkbox.disabled = true;
    checkbox.closest('.pop-task').classList.add('is-done');
    try {
      const previous = await patchTask(id, (task) => {
        const patch = { lastCompletedDate: toDateStr(new Date()), snoozedUntil: null };
        if (task.kind !== 'daily_habit') patch.status = 'done';
        return patch;
      });
      showToast('Đã hoàn thành.', 'success', async () => {
        try {
          await patchTask(id, () => previous);
          showToast('Đã hoàn tác.');
        } catch (err) {
          showToast(err?.message || 'Không thể hoàn tác.', 'error');
        }
      });
    } catch (err) {
      lastHtml.delete('tasks');
      await refresh();
      showToast(err?.message || 'Không thể cập nhật.', 'error');
    }
  }

  function setDefaultTaskTime() {
    const now = new Date();
    const step = 5 * 60000;
    const due = new Date(Math.ceil((now.getTime() + 60 * 60000) / step) * step);
    taskForm.elements.day.value = toDateStr(due) === toDateStr(now) ? '0' : '1';
    taskForm.elements.time.value = toTimeStr(due);
  }

  async function saveTask() {
    const { title, day, time } = taskForm.elements;
    if (!title.value.trim()) {
      title.focus();
      throw new Error('Vui lòng nhập nội dung cần nhắc.');
    }
    const dueAt = `${addDays(toDateStr(new Date()), Number(day.value))}T${time.value}`;
    const due = parseLocalDateTime(dueAt);
    if (!due) {
      time.focus();
      throw new Error('Vui lòng chọn giờ nhắc.');
    }
    const minutesLeft = (due.getTime() - Date.now()) / 60000;
    if (minutesLeft <= 0) {
      time.focus();
      throw new Error('Giờ này đã qua. Hãy chọn giờ khác hoặc ngày mai.');
    }
    // If the default lead time has already passed, remind exactly at the due time instead.
    const lead = data[STORAGE_KEYS.SETTINGS].defaultRemindBeforeMin;
    const task = sanitizeTask({
      title: title.value,
      kind: 'deadline',
      dueAt,
      repeat: 'none',
      remindBeforeMin: lead < minutesLeft ? lead : 0,
      priority: 'medium',
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await updateKey(STORAGE_KEYS.TASKS, (tasks) => [...tasks, task]);
    taskForm.reset();
    setDefaultTaskTime();
    title.focus();
    return `Đã lưu nhắc việc lúc ${formatViDateTime(dueAt)}.`;
  }

  async function saveExpense() {
    const { amount, category, note } = expenseForm.elements;
    const value = parseVndInput(amount.value);
    if (value === null) {
      amount.focus();
      throw new Error('Số tiền phải là số nguyên lớn hơn 0.');
    }
    const type = category.value === INCOME_CATEGORY ? 'income' : 'expense';
    const expense = sanitizeExpense({
      type,
      amount: value,
      category: category.value,
      note: note.value,
      date: toDateStr(new Date()),
      createdAt: Date.now(),
    });
    await updateKey(STORAGE_KEYS.EXPENSES, (expenses) => [...expenses, expense]);
    expenseForm.reset();
    amount.focus();
    return `Đã lưu khoản ${type === 'income' ? 'thu' : 'chi'} ${formatVnd(value)}.`;
  }

  function bindForm(form, save) {
    const submitBtn = form.querySelector('[type="submit"]');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (submitBtn.disabled) return;
      submitBtn.disabled = true;
      try {
        const message = await save();
        await refresh();
        showToast(message);
      } catch (err) {
        showToast(err?.message || 'Không thể lưu. Vui lòng thử lại.', 'error');
      } finally {
        submitBtn.disabled = false;
      }
    });
  }

  function selectTab(tab) {
    for (const btn of root.querySelectorAll('[data-tab]')) {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    taskForm.hidden = tab !== 'task';
    expenseForm.hidden = tab !== 'expense';
    (tab === 'task' ? taskForm.elements.title : expenseForm.elements.amount).focus();
  }

  root.addEventListener('click', async (ev) => {
    const tab = ev.target.closest('[data-tab]');
    if (tab) return selectTab(tab.dataset.tab);
    const link = ev.target.closest('[data-open]');
    if (!link) return;
    try {
      await openOrFocusDashboard(link.dataset.open);
    } catch (err) {
      console.error('[popup] open dashboard error:', err);
      showToast('Không mở được Dashboard.', 'error');
    }
  });
  root.addEventListener('change', (ev) => {
    if (ev.target.matches('[data-task-id]')) void completeTask(ev.target);
  });
  expenseForm.elements.amount.addEventListener('blur', (ev) => {
    const value = parseVndInput(ev.target.value);
    if (value !== null) ev.target.value = value.toLocaleString('vi-VN');
  });

  bindForm(taskForm, saveTask);
  bindForm(expenseForm, saveExpense);
  setDefaultTaskTime();
  render();

  // BACKUP_KEYS is every business key, i.e. everything except _meta.
  subscribe(BACKUP_KEYS, () => void refresh());
  setInterval(render, TICK_MS);
}
