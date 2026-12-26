import { PRIORITIES, PRIORITY_LABELS, STORAGE_KEYS } from '../../shared/constants.js';
import { createCloseGuard, readFields } from '../../shared/close-guard.js';
import {
  formatCountdown,
  formatViDate,
  formatViDateTime,
  isValidTimeStr,
  parseLocalDateTime,
  toDateStr,
  toLocalIsoMinute,
  toTimeStr,
} from '../../shared/date-utils.js';
import { escapeHtml } from '../../shared/format-utils.js';
import { getRemindOffsets, readRemindFields, remindChoicesHtml } from '../../shared/remind-offsets.js';
import { getKey } from '../../shared/storage.js';
import {
  computeTaskStats,
  createTask,
  deleteTask,
  filterTasks,
  isTaskDoneToday,
  isTaskOverdue,
  listSubjectSuggestions,
  listTasks,
  restoreTask,
  snoozeTask,
  toggleTaskDone,
  updateTask,
} from './tasks.service.js';

const MINUTE_MS = 60_000;
const COUNTDOWN_LIMIT_MS = 48 * 60 * MINUTE_MS;
const UNDO_MS = 6000;

const FILTERS = [
  { key: 'all', stat: 'total', label: 'Tất cả' },
  { key: 'today', stat: 'today', label: 'Hôm nay' },
  { key: 'upcoming', stat: 'upcoming', label: 'Sắp tới' },
  { key: 'overdue', stat: 'overdue', label: 'Quá hạn' },
  { key: 'daily', stat: 'daily', label: 'Nhắc hàng ngày' },
  { key: 'done', stat: 'done', label: 'Đã xong' },
];

const PRIORITY_BADGES = { high: 'badge-danger', medium: 'badge-warning', low: 'badge-neutral' };

const REMIND_OPTIONS = [
  [0, 'Đúng giờ'],
  [5, 'Trước 5 phút'],
  [10, 'Trước 10 phút'],
  [15, 'Trước 15 phút'],
  [30, 'Trước 30 phút'],
  [60, 'Trước 1 giờ'],
  [120, 'Trước 2 giờ'],
  [1440, 'Trước 1 ngày'],
];

function icon(paths) {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

const ICONS = {
  snooze: icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  edit: icon('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
  delete: icon('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>'),
  close: icon('<path d="M18 6L6 18"/><path d="M6 6l12 12"/>'),
};

const SHELL_HTML = `
  <header class="page-header">
    <div>
      <h1 class="page-title">Nhắc việc</h1>
      <p class="page-subtitle">Theo dõi deadline và thói quen hàng ngày</p>
    </div>
    <button type="button" class="btn btn-primary" data-action="add" title="Ctrl+N">+ Thêm nhắc việc</button>
  </header>
  <div class="task-stats" data-role="stats" role="group" aria-label="Lọc theo trạng thái"></div>
  <div class="task-toolbar">
    <input type="search" class="input" data-role="search" placeholder="Tìm theo tên, môn học, ghi chú..." aria-label="Tìm kiếm nhắc việc" />
    <select class="select" data-role="priority" aria-label="Lọc theo mức ưu tiên">
      <option value="">Mọi mức ưu tiên</option>
      ${PRIORITIES.map((p) => `<option value="${p}">Ưu tiên: ${PRIORITY_LABELS[p]}</option>`).join('')}
    </select>
  </div>
  <div class="task-list" data-role="list"></div>
  <div data-role="undo"></div>
  <div data-role="modal"></div>
`;

/** Lowercase without diacritics, so "on tap" matches "Ôn tập". */
function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

function compareTasks(todayStr) {
  const sortKey = (t) => (t.kind === 'daily_habit' ? `${todayStr}T${t.dailyTime || '99:99'}` : t.dueAt || '9999');
  return (a, b) => {
    const doneDiff = Number(isTaskDoneToday(a, todayStr)) - Number(isTaskDoneToday(b, todayStr));
    if (doneDiff !== 0) return doneDiff;
    return sortKey(a).localeCompare(sortKey(b))
      || PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority);
  };
}

function describeTiming(task, now, done) {
  if (task.kind === 'daily_habit') {
    const repeat = task.repeat === 'weekdays' ? 'Thứ 2 - Thứ 6' : 'Hàng ngày';
    return `${repeat} lúc ${task.dailyTime || '--:--'}`;
  }
  const due = parseLocalDateTime(task.dueAt);
  if (!due) return 'Chưa đặt hạn';
  const label = `Hạn ${formatViDateTime(task.dueAt)}`;
  const diffMs = due.getTime() - now;
  if (done || Math.abs(diffMs) > COUNTDOWN_LIMIT_MS) return label;
  if (Math.abs(diffMs) < MINUTE_MS) return `${label} · đến hạn ngay bây giờ`;
  return `${label} · ${diffMs < 0 ? 'quá hạn' : 'còn'} ${formatCountdown(diffMs)}`;
}

/** e.g. "Thứ 5, 24/12/2026 lúc 15:52" */
function formatDuePreview(dueAt) {
  const due = parseLocalDateTime(dueAt);
  return due ? `${formatViDate(due)} lúc ${toTimeStr(due)}` : 'Chưa chọn ngày giờ hợp lệ';
}

/** A completed deadline moved to a new, future due time can be reopened. */
function canReopen(task, dueAt) {
  if (task?.kind !== 'deadline' || task.status !== 'done' || dueAt === task.dueAt) return false;
  const due = parseLocalDateTime(dueAt);
  return due !== null && due.getTime() > Date.now();
}

function renderCard(task, now, todayStr, snoozeMin) {
  const done = isTaskDoneToday(task, todayStr);
  const overdue = isTaskOverdue(task, now);
  const id = escapeHtml(task.id);
  const title = escapeHtml(task.title);
  const snoozed = !done && task.snoozedUntil > now;
  const actionBtn = (action, label) =>
    `<button type="button" class="btn btn-ghost btn-icon" data-action="${action}" data-id="${id}" title="${label}" aria-label="${label}: ${title}">${ICONS[action]}</button>`;

  return `
    <article class="card task-card${done ? ' is-done' : ''}${overdue ? ' is-overdue' : ''}">
      <input type="checkbox" class="task-check" data-action="toggle" data-id="${id}" aria-label="Hoàn thành: ${title}"${done ? ' checked' : ''} />
      <div class="task-body">
        <div class="task-title">${title}</div>
        ${task.note ? `<div class="task-note">${escapeHtml(task.note)}</div>` : ''}
        <div class="task-meta">
          <span class="badge ${PRIORITY_BADGES[task.priority]}">${PRIORITY_LABELS[task.priority]}</span>
          ${task.subject ? `<span class="badge badge-primary task-subject">${escapeHtml(task.subject)}</span>` : ''}
          <span class="task-time tabular-nums">${escapeHtml(describeTiming(task, now, done))}</span>
          ${snoozed ? `<span class="badge badge-neutral">Báo lại lúc ${toTimeStr(new Date(task.snoozedUntil))}</span>` : ''}
        </div>
      </div>
      <div class="task-actions">
        ${done ? '' : actionBtn('snooze', `Báo lại sau ${snoozeMin} phút`)}
        ${actionBtn('edit', 'Sửa')}
        ${actionBtn('delete', 'Xóa')}
      </div>
    </article>`;
}

function renderOptions(options, selected) {
  return options
    .map(([value, label]) => `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`)
    .join('');
}

function renderTaskForm(task, defaultRemindMin, subjects) {
  const isHabit = task?.kind === 'daily_habit';
  const remind = task?.remindBeforeMin ?? defaultRemindMin;
  const remindOptions = REMIND_OPTIONS.some(([value]) => value === remind)
    ? REMIND_OPTIONS
    : [...REMIND_OPTIONS, [remind, `Trước ${remind} phút`]].sort((a, b) => a[0] - b[0]);
  const remindOffsets = task && !isHabit ? getRemindOffsets(task) : [...new Set([1440, defaultRemindMin])];
  const defaultDue = toLocalIsoMinute(new Date(Date.now() + 60 * MINUTE_MS));

  return `
    <form class="modal-dialog" data-role="task-form" role="dialog" aria-modal="true" aria-labelledby="task-modal-title" novalidate>
      <div class="modal-header">
        <h2 class="modal-title" id="task-modal-title">${task ? 'Sửa nhắc việc' : 'Thêm nhắc việc'}</h2>
        <button type="button" class="btn btn-ghost btn-icon" data-action="close-modal" aria-label="Đóng">${ICONS.close}</button>
      </div>
      <div class="form-group">
        <label class="form-label" for="task-title">Tên công việc *</label>
        <input class="input" id="task-title" name="title" maxlength="200" autocomplete="off" value="${escapeHtml(task?.title)}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="task-kind">Loại nhắc</label>
        <select class="select" id="task-kind" name="kind">
          ${renderOptions([['deadline', 'Deadline (một lần)'], ['daily_habit', 'Thói quen lặp lại']], isHabit ? 'daily_habit' : 'deadline')}
        </select>
      </div>
      <div class="form-group" data-kind="deadline">
        <label class="form-label" for="task-due">Hạn hoàn thành *</label>
        <input class="input" id="task-due" name="dueAt" type="datetime-local" aria-describedby="task-due-preview" value="${escapeHtml(task?.dueAt || defaultDue)}" />
        <p class="task-due-preview tabular-nums" id="task-due-preview" data-role="due-preview" aria-live="polite"></p>
        <p class="task-due-past" data-role="due-past" role="status" hidden>Hạn này đã qua nên app sẽ không nhắc.</p>
        <label class="task-reopen" data-role="reopen" hidden>
          <input type="checkbox" name="reopen" checked />
          <span>Mở lại việc này để nhận nhắc nhở vào hạn mới</span>
        </label>
      </div>
      <div class="form-row" data-kind="daily_habit">
        <div class="form-group">
          <label class="form-label" for="task-time">Giờ nhắc *</label>
          <input class="input" id="task-time" name="dailyTime" type="time" value="${escapeHtml(task?.dailyTime || '20:00')}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="task-repeat">Lặp lại</label>
          <select class="select" id="task-repeat" name="repeat">
            ${renderOptions([['daily', 'Hàng ngày'], ['weekdays', 'Thứ 2 - Thứ 6']], task?.repeat === 'weekdays' ? 'weekdays' : 'daily')}
          </select>
        </div>
      </div>
      <div class="form-group" data-kind="deadline">
        <div class="form-label">Nhắc trước (chọn được nhiều lần)</div>
        ${remindChoicesHtml(remindOffsets)}
      </div>
      <div class="form-row">
        <div class="form-group" data-kind="daily_habit">
          <label class="form-label" for="task-remind">Nhắc trước</label>
          <select class="select" id="task-remind" name="remindBeforeMin">${renderOptions(remindOptions, remind)}</select>
        </div>
        <div class="form-group">
          <label class="form-label" for="task-priority">Mức ưu tiên</label>
          <select class="select" id="task-priority" name="priority">
            ${renderOptions(PRIORITIES.map((p) => [p, PRIORITY_LABELS[p]]), task?.priority || 'medium')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="task-subject">Môn học / Nhóm</label>
          <input class="input" id="task-subject" name="subject" maxlength="100" autocomplete="off" spellcheck="false" list="task-subject-list" value="${escapeHtml(task?.subject)}" />
          <datalist id="task-subject-list">
            ${subjects.map(({ subject, codes }) => `<option value="${escapeHtml(subject)}" label="${escapeHtml([...codes].join(', '))}"></option>`).join('')}
          </datalist>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="task-note">Ghi chú</label>
        <textarea class="textarea" id="task-note" name="note" maxlength="1000">${escapeHtml(task?.note)}</textarea>
      </div>
      <p class="task-form-error" data-role="form-error" role="alert" hidden></p>
      <div class="modal-footer">
        <button type="button" class="btn" data-action="close-modal">Hủy</button>
        <button type="submit" class="btn btn-primary">${task ? 'Lưu thay đổi' : 'Thêm'}</button>
      </div>
    </form>`;
}

function renderDeleteDialog(task) {
  return `
    <div class="modal-dialog" role="alertdialog" aria-modal="true" aria-labelledby="task-delete-title">
      <h2 class="modal-title" id="task-delete-title">Xóa nhắc việc?</h2>
      <p class="task-delete-text">"${escapeHtml(task.title)}" sẽ bị xóa. Bạn có ${UNDO_MS / 1000} giây để hoàn tác.</p>
      <div class="modal-footer">
        <button type="button" class="btn" data-action="close-modal" data-autofocus>Hủy</button>
        <button type="button" class="btn btn-danger" data-action="confirm-delete" data-id="${escapeHtml(task.id)}">Xóa</button>
      </div>
    </div>`;
}

function renderUndoBar(task) {
  const title = escapeHtml(task.title);
  return `
    <div class="task-undo" role="status">
      <span class="task-undo-text" title="${title}">Đã xóa nhắc việc "${title}"</span>
      <span aria-hidden="true">·</span>
      <button type="button" class="task-undo-btn" data-action="undo-delete">Hoàn tác</button>
    </div>`;
}

/** @returns {{ payload?: object, error?: string, field?: string }} */
function readTaskForm(form) {
  const values = Object.fromEntries(new FormData(form));
  const title = values.title.trim();
  if (!title) return { error: 'Vui lòng nhập tên công việc.', field: 'title' };

  const isHabit = values.kind === 'daily_habit';
  if (isHabit && !isValidTimeStr(values.dailyTime)) {
    return { error: 'Vui lòng chọn giờ nhắc hợp lệ.', field: 'dailyTime' };
  }
  if (!isHabit && !parseLocalDateTime(values.dueAt)) {
    return { error: 'Vui lòng chọn hạn hoàn thành hợp lệ.', field: 'dueAt' };
  }
  const remind = isHabit ? { remindBeforeMin: Number(values.remindBeforeMin), remindOffsets: [] } : readRemindFields(form);
  if (!isHabit && remind.remindOffsets.length === 0) {
    return { error: 'Vui lòng chọn ít nhất một lần nhắc.', field: 'remindOffsets' };
  }
  return {
    payload: {
      title,
      kind: values.kind,
      dueAt: isHabit ? null : values.dueAt,
      dailyTime: isHabit ? values.dailyTime : null,
      repeat: isHabit ? values.repeat : 'none',
      ...remind,
      priority: values.priority,
      subject: values.subject.trim(),
      note: values.note.trim(),
    },
  };
}

export async function mount(container, ctx) {
  const { navigate, showToast } = ctx;
  const state = { tasks: [], schedule: null, settings: null, filter: 'all', search: '', priority: '' };
  let refreshSeq = 0;
  let disposed = false;
  let editingTask = null;
  let focusBeforeModal = null;
  let canClose = null;
  let deleted = null; // waiting for "Hoàn tác"
  let undoTimer = null;

  container.innerHTML = SHELL_HTML;
  const role = (name) => container.querySelector(`[data-role="${name}"]`);
  const statsEl = role('stats');
  const listEl = role('list');
  const undoEl = role('undo');
  const modalEl = role('modal');

  function renderStats(now) {
    const stats = computeTaskStats(state.tasks, now);
    statsEl.innerHTML = FILTERS.map(({ key, stat, label }) => {
      const active = state.filter === key;
      return `
        <button type="button" class="task-stat task-stat-${key}${active ? ' active' : ''}" data-action="filter" data-id="${key}" aria-pressed="${active}">
          <span class="task-stat-value tabular-nums">${stats[stat]}</span>
          <span class="task-stat-label">${label}</span>
        </button>`;
    }).join('');
  }

  let showDone = false;

  function renderList(now) {
    const todayStr = toDateStr(new Date(now));
    const query = normalizeText(state.search.trim());
    const visible = filterTasks(state.tasks, state.filter, now)
      .filter((t) => !state.priority || t.priority === state.priority)
      .filter((t) => !query || normalizeText(`${t.title} ${t.subject} ${t.note}`).includes(query))
      .sort(compareTasks(todayStr));

    if (state.tasks.length === 0) {
      listEl.innerHTML = `
        <div class="card empty-state">
          <div class="empty-state-title">Chào bạn! Chưa có nhắc việc nào</div>
          <p>Bấm <strong>"+ Thêm nhắc việc"</strong> ở phía trên để tạo deadline hoặc thói quen đầu tiên.</p>
          <p>Muốn xem thử trước? Vào <strong>Cài đặt &amp; Backup → Nạp dữ liệu mẫu</strong> (dữ liệu mẫu sẽ thay thế toàn bộ dữ liệu hiện có).</p>
          <button type="button" class="btn task-empty-action" data-action="open-settings">Mở Cài đặt &amp; Backup</button>
        </div>`;
      return;
    }
    if (visible.length === 0) {
      listEl.innerHTML = `
        <div class="card empty-state">
          <div class="empty-state-title">Không có nhắc việc phù hợp</div>
          <div>Thử đổi bộ lọc hoặc từ khóa tìm kiếm.</div>
        </div>`;
      return;
    }
    const cards = (tasks) =>
      tasks.map((task) => renderCard(task, now, todayStr, state.settings.defaultSnoozeMin)).join('');
    // Finished tasks are sorted last. They fold away under "Tất cả", but a search shows every match
    const firstDone = visible.findIndex((t) => isTaskDoneToday(t, todayStr));
    if (state.filter !== 'all' || query || firstDone === -1) {
      listEl.innerHTML = cards(visible);
      return;
    }
    const allDone = `<p class="task-all-done">Không còn việc nào chưa xong${state.priority ? ' ở mức ưu tiên này' : ''}.</p>`;
    listEl.innerHTML = `
      ${firstDone === 0 ? allDone : cards(visible.slice(0, firstDone))}
      <button type="button" class="btn task-done-toggle tabular-nums" data-action="toggle-done" aria-expanded="${showDone}">
        ${icon('<path d="M9 6l6 6-6 6"/>')}Đã xong (${visible.length - firstDone})
      </button>
      ${showDone ? cards(visible.slice(firstDone).sort((a, b) => b.updatedAt - a.updatedAt)) : ''}`;
  }

  function render() {
    // Re-rendering replaces the focused button; put keyboard focus back on its successor
    const focused = document.activeElement;
    const focusKey = statsEl.contains(focused) || listEl.contains(focused) ? { ...focused.dataset } : null;

    const now = Date.now();
    renderStats(now);
    renderList(now);

    if (focusKey?.action) {
      const successor = [...container.querySelectorAll('[data-action]')].find(
        (el) => el.dataset.action === focusKey.action && el.dataset.id === focusKey.id
      );
      // A task that was just ticked may now be hidden in the closed fold
      (successor || listEl.querySelector('[data-action="toggle-done"]'))?.focus({ preventScroll: true });
    }
  }

  async function refresh() {
    const seq = ++refreshSeq;
    const [tasks, schedule, settings] = await Promise.all([
      listTasks(),
      getKey(STORAGE_KEYS.SCHEDULE),
      getKey(STORAGE_KEYS.SETTINGS),
    ]);
    if (disposed || seq !== refreshSeq) return;
    state.tasks = tasks;
    state.schedule = schedule;
    state.settings = settings;
    render();
  }

  function closeModal() {
    if (!modalEl.firstElementChild) return;
    modalEl.innerHTML = '';
    editingTask = null;
    if (focusBeforeModal?.isConnected) focusBeforeModal.focus();
    focusBeforeModal = null;
  }

  function openModal(html) {
    focusBeforeModal = document.activeElement;
    modalEl.innerHTML = `<div class="modal-backdrop">${html}</div>`;
    canClose = createCloseGuard(() => readFields(modalEl), showToast);
  }

  function requestClose(options) {
    if (modalEl.firstElementChild && canClose(options)) closeModal();
  }

  function syncKindFields(form) {
    for (const el of form.querySelectorAll('[data-kind]')) {
      el.hidden = el.dataset.kind !== form.elements.kind.value;
    }
  }

  function syncDueFields(form) {
    const dueAt = form.elements.dueAt.value;
    role('due-preview').textContent = formatDuePreview(dueAt);
    role('reopen').hidden = !canReopen(editingTask, dueAt);
    const due = parseLocalDateTime(dueAt);
    role('due-past').hidden = !due || due.getTime() > Date.now() - MINUTE_MS || editingTask?.status === 'done';
  }

  function openTaskModal(task = null) {
    const subjects = listSubjectSuggestions(state.schedule, state.tasks);
    openModal(renderTaskForm(task, state.settings.defaultRemindBeforeMin, subjects));
    editingTask = task;
    const form = role('task-form');
    syncKindFields(form);
    syncDueFields(form);
    form.elements.title.focus();
  }

  function openDeleteModal(task) {
    openModal(renderDeleteDialog(task));
    modalEl.querySelector('[data-autofocus]').focus();
  }

  async function submitTaskForm(form) {
    const errorEl = role('form-error');
    const { payload, error, field } = readTaskForm(form);
    errorEl.hidden = !error;
    errorEl.textContent = error || '';
    if (error) {
      form.querySelector(`[name="${field}"]`).focus();
      errorEl.scrollIntoView({ block: 'nearest' });
      return;
    }

    const submitBtn = form.querySelector('[type="submit"]');
    submitBtn.disabled = true;
    try {
      if (editingTask) {
        const patch = { ...payload };
        const kindChanged = payload.kind !== editingTask.kind;
        if (kindChanged) Object.assign(patch, { status: 'pending', lastCompletedDate: null });
        // A pending snooze refers to the old time
        if (kindChanged || payload.dueAt !== editingTask.dueAt || payload.dailyTime !== editingTask.dailyTime) {
          patch.snoozedUntil = null;
        }
        const reopened = form.elements.reopen.checked && canReopen(editingTask, payload.dueAt);
        if (reopened) Object.assign(patch, { status: 'pending', snoozedUntil: null });
        const updated = await updateTask(editingTask.id, patch);
        if (!updated) throw new Error('Nhắc việc này không còn tồn tại.');
        showToast(reopened ? 'Đã lưu và mở lại nhắc việc.' : 'Đã lưu thay đổi.', 'success');
      } else {
        await createTask(payload);
        showToast('Đã thêm nhắc việc.', 'success');
      }
      closeModal();
      await refresh();
    } catch (err) {
      submitBtn.disabled = false;
      throw err;
    }
  }

  function clearUndo() {
    clearTimeout(undoTimer);
    deleted = null;
    undoEl.innerHTML = '';
  }

  /** The bar held keyboard focus: hand it to the restored task, else to the one now in its place. */
  function focusAfterUndo({ task, position }) {
    const buttons = [...listEl.querySelectorAll('[data-action="delete"]')];
    const next = buttons.find((el) => el.dataset.id === task.id)
      // Restored, but its card is folded away
      || (state.tasks.some((t) => t.id === task.id) && listEl.querySelector('[data-action="toggle-done"]'))
      || buttons[position] || buttons.at(-1);
    (next || container.querySelector('[data-action="add"]')).focus({ preventScroll: true });
  }

  /** `item`: result of `deleteTask` plus `position`, the place of its card in the list. */
  function showUndo(item) {
    clearUndo();
    deleted = item;
    undoEl.innerHTML = renderUndoBar(item.task);
    undoEl.querySelector('button').focus({ preventScroll: true });
    undoTimer = setTimeout(() => {
      const hadFocus = undoEl.contains(document.activeElement);
      clearUndo();
      if (hadFocus) focusAfterUndo(item);
    }, UNDO_MS);
  }

  async function undoDelete() {
    const item = deleted;
    if (!item) return;
    // Before the write, so that a double click restores only once
    clearUndo();
    try {
      await restoreTask(item);
    } catch (err) {
      console.error('[tasks] restore failed:', err);
      showToast('Không khôi phục được nhắc việc, vui lòng thử lại.', 'error');
      if (!disposed && !deleted) showUndo(item);
      return;
    }
    // Not refresh(): it may leave the rendering to a later call, and the card must exist to get focus
    state.tasks = await listTasks();
    if (disposed) return;
    showToast('Đã khôi phục nhắc việc.', 'success');
    render();
    if (!modalEl.firstElementChild) focusAfterUndo(item);
  }

  async function handleAction(action, id) {
    const task = state.tasks.find((t) => t.id === id);
    switch (action) {
      case 'add':
        openTaskModal();
        break;
      case 'open-settings':
        navigate('#settings');
        break;
      case 'filter':
        state.filter = id;
        render();
        break;
      case 'toggle-done':
        showDone = !showDone;
        render();
        break;
      case 'close-modal':
        closeModal();
        break;
      case 'edit':
        if (task) openTaskModal(task);
        break;
      case 'delete':
        if (task) openDeleteModal(task);
        break;
      case 'confirm-delete': {
        const position = [...listEl.querySelectorAll('[data-action="delete"]')].findIndex((el) => el.dataset.id === id);
        const item = await deleteTask(id);
        if (disposed) return;
        closeModal();
        if (item) showUndo({ ...item, position });
        await refresh();
        break;
      }
      case 'undo-delete':
        await undoDelete();
        break;
      case 'toggle': {
        const updated = await toggleTaskDone(id);
        if (updated) {
          showToast(isTaskDoneToday(updated) ? 'Đã hoàn thành.' : 'Đã chuyển về chưa xong.', 'success');
        }
        await refresh();
        break;
      }
      case 'snooze': {
        const minutes = state.settings.defaultSnoozeMin;
        const updated = await snoozeTask(id, minutes);
        if (updated) showToast(`Sẽ báo lại sau ${minutes} phút.`, 'success');
        await refresh();
        break;
      }
      default:
    }
  }

  function reportError(err) {
    console.error('[tasks]', err);
    if (!disposed) showToast(err?.message || 'Đã xảy ra lỗi, vui lòng thử lại.', 'error');
  }

  function onClick(ev) {
    const target = ev.target.closest('[data-action]');
    if (target) handleAction(target.dataset.action, target.dataset.id).catch(reportError);
  }

  // mousedown rather than click: a text selection dragged out of the dialog must not close it
  function onMouseDown(ev) {
    if (ev.target.classList.contains('modal-backdrop')) requestClose();
  }

  function onInput(ev) {
    if (ev.target.name === 'dueAt') syncDueFields(ev.target.form);
    if (ev.target.dataset.role !== 'search') return;
    state.search = ev.target.value;
    render();
  }

  function onChange(ev) {
    if (ev.target.dataset.role === 'priority') {
      state.priority = ev.target.value;
      render();
    } else if (ev.target.name === 'kind') {
      syncKindFields(ev.target.form);
    } else if (ev.target.name === 'dueAt') {
      syncDueFields(ev.target.form);
    }
  }

  function onSubmit(ev) {
    ev.preventDefault();
    submitTaskForm(ev.target).catch(reportError);
  }

  function onKeyDown(ev) {
    // Enter still held down from "Xóa" must not press "Hoàn tác" as well
    if (ev.key === 'Enter' && ev.repeat && undoEl.contains(ev.target)) ev.preventDefault();
    if (ev.key === 'Escape' && !ev.repeat) requestClose({ byEscape: true });
  }

  await refresh();

  container.addEventListener('click', onClick);
  container.addEventListener('mousedown', onMouseDown);
  container.addEventListener('input', onInput);
  container.addEventListener('change', onChange);
  container.addEventListener('submit', onSubmit);
  document.addEventListener('keydown', onKeyDown);
  // Keeps countdowns and overdue state current while the tab stays open
  const tickTimer = setInterval(render, MINUTE_MS);

  function unmount() {
    disposed = true;
    clearInterval(tickTimer);
    clearUndo();
    container.removeEventListener('click', onClick);
    container.removeEventListener('mousedown', onMouseDown);
    container.removeEventListener('input', onInput);
    container.removeEventListener('change', onChange);
    container.removeEventListener('submit', onSubmit);
    document.removeEventListener('keydown', onKeyDown);
    container.innerHTML = '';
  }

  return { refresh, unmount, addNew: () => openTaskModal(), canLeave: () => !modalEl.firstElementChild || canClose() };
}
