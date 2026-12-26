import { createCloseGuard, readFields } from '../../shared/close-guard.js';
import { PRIORITIES, PRIORITY_LABELS } from '../../shared/constants.js';
import { addDays, formatViDate, formatViShortDate, getWeekStartStr, isValidDateStr, toDateStr } from '../../shared/date-utils.js';
import { escapeHtml } from '../../shared/format-utils.js';
import {
  addChecklistItem,
  computeProgress,
  createPlan,
  deleteChecklistItem,
  deletePlan,
  getPlansForTarget,
  getUnfinishedBefore,
  listPlans,
  movePlans,
  setPlanStatus,
  toggleChecklistItem,
  updatePlan,
} from './planner.service.js';

const STATUS_LABELS = Object.freeze({
  todo: 'Chưa làm',
  doing: 'Đang làm',
  done: 'Hoàn thành',
});

const SCOPE_LABELS = Object.freeze({ day: 'Ngày', week: 'Tuần' });

const PRIORITY_BADGES = Object.freeze({
  high: 'badge-danger',
  medium: 'badge-warning',
  low: 'badge-neutral',
});

function formatWeekRange(dateStr) {
  const start = getWeekStartStr(dateStr);
  const end = addDays(start, 6);
  return `Tuần ${formatViShortDate(start)} – ${formatViShortDate(end)}/${end.slice(0, 4)}`;
}

function renderOptions(labels, selected) {
  return Object.entries(labels)
    .map(([value, label]) => `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`)
    .join('');
}

function renderChecklistItem(planId, item) {
  const pid = escapeHtml(planId);
  const iid = escapeHtml(item.id);
  const text = escapeHtml(item.text);
  return `
    <li class="check-item${item.done ? ' is-done' : ''}">
      <label class="check-label">
        <input type="checkbox" data-change="toggle-item" data-plan-id="${pid}" data-item-id="${iid}" data-focus-key="toggle:${pid}:${iid}"${item.done ? ' checked' : ''} />
        <span class="check-text">${text}</span>
      </label>
      <button type="button" class="btn btn-ghost btn-icon check-delete" data-action="delete-item" data-plan-id="${pid}" data-item-id="${iid}" aria-label="Xóa mục: ${text}" title="Xóa mục">×</button>
    </li>`;
}

function renderPlanCard(plan, draftText) {
  const id = escapeHtml(plan.id);
  const title = escapeHtml(plan.title);
  const doneCount = plan.checklist.filter((c) => c.done).length;
  return `
    <article class="card plan-card priority-${escapeHtml(plan.priority)}${plan.status === 'done' ? ' is-done' : ''}">
      <div class="plan-head">
        <h3 class="plan-title">${title}</h3>
        <div class="plan-actions">
          <select class="select plan-status status-${escapeHtml(plan.status)}" data-change="set-status" data-plan-id="${id}" data-focus-key="status:${id}" aria-label="Trạng thái: ${title}">
            ${renderOptions(STATUS_LABELS, plan.status)}
          </select>
          <button type="button" class="btn btn-ghost btn-sm" data-action="edit-plan" data-plan-id="${id}" data-focus-key="edit:${id}" aria-label="Sửa kế hoạch: ${title}">Sửa</button>
          <button type="button" class="btn btn-ghost btn-sm plan-delete" data-action="delete-plan" data-plan-id="${id}" data-focus-key="delete:${id}" aria-label="Xóa kế hoạch: ${title}">Xóa</button>
        </div>
      </div>
      ${plan.checklist.length > 0 ? `
        <div class="check-count tabular-nums">Checklist ${doneCount}/${plan.checklist.length}</div>
        <ul class="check-list">${plan.checklist.map((c) => renderChecklistItem(plan.id, c)).join('')}</ul>` : ''}
      <form class="check-add" data-submit="add-item" data-plan-id="${id}">
        <input type="text" class="input" name="text" data-draft="${id}" data-focus-key="add:${id}" value="${escapeHtml(draftText)}" placeholder="Thêm mục con..." aria-label="Thêm mục con cho: ${title}" autocomplete="off" />
        <button type="submit" class="btn btn-sm">Thêm</button>
      </form>
    </article>`;
}

/** Unfinished plans of earlier days, shown only while looking at today (or this week). */
function renderUnfinished(plans, scope) {
  if (plans.length === 0) return '';
  const target = scope === 'week' ? 'tuần này' : 'hôm nay';
  const rows = plans.map((plan) => {
    const id = escapeHtml(plan.id);
    const title = escapeHtml(plan.title);
    const doneCount = plan.checklist.filter((c) => c.done).length;
    const when = scope === 'week' ? formatWeekRange(plan.targetDate) : formatViDate(plan.targetDate);
    return `
      <li class="unfinished-row" tabindex="-1">
        <div class="unfinished-text">
          <div class="unfinished-title">${title}</div>
          <div class="unfinished-meta tabular-nums">${when}${plan.checklist.length > 0 ? ` · Checklist ${doneCount}/${plan.checklist.length}` : ''}</div>
        </div>
        <button type="button" class="btn btn-sm" data-action="move-plan" data-plan-id="${id}" data-focus-key="move:${id}" aria-label="Chuyển sang ${target}: ${title}">Chuyển sang ${target}</button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="finish-plan" data-plan-id="${id}" data-focus-key="finish:${id}" aria-label="Đánh dấu xong: ${title}">Đánh dấu xong</button>
      </li>`;
  });
  return `
    <section class="card unfinished-card" aria-label="Kế hoạch chưa xong từ trước">
      <div class="unfinished-head">
        <h2 class="unfinished-heading">Còn ${plans.length} kế hoạch chưa xong từ trước</h2>
        ${plans.length > 1 ? '<button type="button" class="btn btn-primary btn-sm" data-action="move-all" data-focus-key="move-all">Chuyển tất cả</button>' : ''}
      </div>
      <ul class="unfinished-list">${rows.join('')}</ul>
    </section>`;
}

function renderGroups(plans, drafts, scope) {
  if (plans.length === 0) {
    return `
      <div class="card">
        <div class="empty-state">
          <div class="empty-state-title">Chưa có kế hoạch cho ${scope === 'week' ? 'tuần' : 'ngày'} này</div>
          <div>Thêm kế hoạch đầu tiên để bắt đầu theo dõi tiến độ.</div>
          <button type="button" class="btn btn-primary empty-cta" data-action="create-plan" title="Ctrl+N">Thêm kế hoạch</button>
        </div>
      </div>`;
  }
  return PRIORITIES.map((priority) => {
    const group = plans.filter((p) => p.priority === priority);
    if (group.length === 0) return '';
    return `
      <section class="plan-group">
        <h2 class="group-title">
          <span class="badge ${PRIORITY_BADGES[priority]}">${escapeHtml(PRIORITY_LABELS[priority])}</span>
          <span class="group-count">${group.length} kế hoạch</span>
        </h2>
        <div class="plan-list">${group.map((p) => renderPlanCard(p, drafts.get(p.id) || '')).join('')}</div>
      </section>`;
  }).join('');
}

function renderPlanModal(plan, defaults) {
  const isEdit = Boolean(plan);
  const values = plan || { title: '', priority: 'medium', status: 'todo', ...defaults };
  return `
    <div class="modal-backdrop">
      <form class="modal-dialog" data-submit="save-plan" role="dialog" aria-modal="true" aria-labelledby="planner-modal-title">
        <div class="modal-header">
          <h2 class="modal-title" id="planner-modal-title">${isEdit ? 'Sửa kế hoạch' : 'Thêm kế hoạch'}</h2>
          <button type="button" class="btn btn-ghost btn-icon" data-action="close-modal" aria-label="Đóng">×</button>
        </div>
        <div class="form-group">
          <label class="form-label" for="planner-title">Tiêu đề</label>
          <input class="input" id="planner-title" name="title" type="text" value="${escapeHtml(values.title)}" autocomplete="off" required data-autofocus />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="planner-scope">Phạm vi</label>
            <select class="select" id="planner-scope" name="scope">${renderOptions(SCOPE_LABELS, values.scope)}</select>
          </div>
          <div class="form-group">
            <label class="form-label" for="planner-date">Ngày mục tiêu</label>
            <input class="input" id="planner-date" name="targetDate" type="date" value="${escapeHtml(values.targetDate)}" required />
            <div class="form-hint" data-role="date-hint"></div>
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="planner-priority">Mức ưu tiên</label>
            <select class="select" id="planner-priority" name="priority">${renderOptions(PRIORITY_LABELS, values.priority)}</select>
          </div>
          <div class="form-group">
            <label class="form-label" for="planner-status">Trạng thái</label>
            <select class="select" id="planner-status" name="status">${renderOptions(STATUS_LABELS, values.status)}</select>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="planner-checklist">${isEdit ? 'Thêm mục checklist mới' : 'Checklist ban đầu'} (mỗi dòng một mục)</label>
          <textarea class="textarea" id="planner-checklist" name="checklist" rows="4"></textarea>
        </div>
        <div class="form-error" data-role="form-error" role="alert" hidden></div>
        <div class="modal-footer">
          <button type="button" class="btn" data-action="close-modal">Hủy</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Lưu thay đổi' : 'Thêm kế hoạch'}</button>
        </div>
      </form>
    </div>`;
}

function renderDeleteModal(plan) {
  return `
    <div class="modal-backdrop">
      <div class="modal-dialog" role="alertdialog" aria-modal="true" aria-labelledby="planner-modal-title" aria-describedby="planner-modal-desc">
        <div class="modal-header">
          <h2 class="modal-title" id="planner-modal-title">Xóa kế hoạch?</h2>
        </div>
        <p class="confirm-text" id="planner-modal-desc">Kế hoạch “${escapeHtml(plan.title)}” và toàn bộ checklist sẽ bị xóa vĩnh viễn.</p>
        <div class="modal-footer">
          <button type="button" class="btn" data-action="close-modal" data-autofocus>Hủy</button>
          <button type="button" class="btn btn-danger" data-action="confirm-delete" data-plan-id="${escapeHtml(plan.id)}">Xóa kế hoạch</button>
        </div>
      </div>
    </div>`;
}

// Outlives the page itself, so half-typed checklist items are still there after visiting another page
const drafts = new Map();

export function hasDraft() {
  return [...drafts.values()].some((text) => text.trim());
}

export async function mount(container, ctx) {
  const { showToast } = ctx;
  const listeners = new AbortController();
  let scope = 'day';
  let anchorDate = toDateStr(new Date());
  let lastToday = anchorDate;
  let plans = [];
  let editingId = null;
  let modalOpener = null;
  let canClose = null;
  let alive = true;
  let refreshSeq = 0;

  container.innerHTML = `
    <header class="page-header">
      <div>
        <h1 class="page-title">Kế hoạch</h1>
        <p class="page-subtitle">Lập kế hoạch theo ngày hoặc tuần và theo dõi tiến độ.</p>
      </div>
      <button type="button" class="btn btn-primary" data-action="create-plan" title="Ctrl+N">Thêm kế hoạch</button>
    </header>
    <div class="planner-toolbar">
      <div class="pill-group" role="group" aria-label="Phạm vi kế hoạch">
        <button type="button" class="pill-btn" data-action="set-scope" data-scope="day">Ngày</button>
        <button type="button" class="pill-btn" data-action="set-scope" data-scope="week">Tuần</button>
      </div>
      <div class="date-nav">
        <button type="button" class="btn btn-sm" data-action="prev" aria-label="Trước">‹</button>
        <button type="button" class="btn btn-sm" data-action="today" data-role="today-btn"></button>
        <button type="button" class="btn btn-sm" data-action="next" aria-label="Sau">›</button>
      </div>
      <div class="date-label tabular-nums" data-role="date-label" aria-live="polite"></div>
    </div>
    <section class="card progress-card" aria-label="Tiến độ">
      <div class="progress-head">
        <span class="progress-title">Tiến độ</span>
        <span class="progress-text tabular-nums" data-role="progress-text"></span>
      </div>
      <div class="progress-bar" data-role="progress-bar" role="progressbar" aria-label="Tiến độ hoàn thành" aria-valuemin="0" aria-valuemax="100">
        <div class="progress-fill" data-role="progress-fill"></div>
      </div>
    </section>
    <div data-role="groups"></div>
    <div data-role="modal-host"></div>`;

  const role = (name) => container.querySelector(`[data-role="${name}"]`);
  const groupsEl = role('groups');
  const modalHost = role('modal-host');

  function render() {
    const isWeek = scope === 'week';
    const today = toDateStr(new Date());
    const visible = getPlansForTarget(plans, scope, anchorDate);

    for (const btn of container.querySelectorAll('[data-action="set-scope"]')) {
      const active = btn.dataset.scope === scope;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    role('today-btn').textContent = isWeek ? 'Tuần này' : 'Hôm nay';
    role('date-label').textContent = isWeek
      ? formatWeekRange(anchorDate)
      : `${formatViDate(anchorDate)}${anchorDate === today ? ' (Hôm nay)' : ''}`;

    const { totalItems, doneItems, pct } = computeProgress(visible);
    role('progress-text').textContent = `${doneItems}/${totalItems} hoàn thành (${pct}%)`;
    role('progress-bar').setAttribute('aria-valuenow', String(pct));
    const fill = role('progress-fill');
    fill.style.width = `${pct}%`;
    fill.classList.toggle('success', totalItems > 0 && doneItems === totalItems);

    // Re-rendering replaces the list, so carry keyboard focus, caret and scroll position over
    const active = document.activeElement;
    const focusKey = groupsEl.contains(active) ? active.dataset.focusKey : null;
    const caret = focusKey && active.dataset.draft ? [active.selectionStart, active.selectionEnd] : null;
    const unfinishedRow = focusKey ? active.closest('.unfinished-row') : null;
    const rowIndex = unfinishedRow ? Array.from(unfinishedRow.parentElement.children).indexOf(unfinishedRow) : -1;
    const listScroll = groupsEl.querySelector('.unfinished-list')?.scrollTop;
    groupsEl.innerHTML = renderUnfinished(getUnfinishedShown(), scope) + renderGroups(visible, drafts, scope);
    const unfinishedList = groupsEl.querySelector('.unfinished-list');
    if (unfinishedList && listScroll) unfinishedList.scrollTop = listScroll;
    if (focusKey) {
      const target = Array.from(groupsEl.querySelectorAll('[data-focus-key]')).find((el) => el.dataset.focusKey === focusKey);
      if (target) {
        target.focus({ preventScroll: true });
        if (caret) target.setSelectionRange(caret[0], caret[1]);
      } else if (rowIndex >= 0) {
        // The row itself, not its button: a held Enter would go on to finish the next plan
        const rows = unfinishedList?.children || [];
        (rows[Math.min(rowIndex, rows.length - 1)] || role('today-btn')).focus({ preventScroll: true });
      }
    }
  }

  function getUnfinishedShown() {
    const today = toDateStr(new Date());
    const showsCurrent = scope === 'week'
      ? getWeekStartStr(anchorDate) === getWeekStartStr(today)
      : anchorDate === today;
    return showsCurrent ? getUnfinishedBefore(plans, scope, today) : [];
  }

  function moveToCurrent(ids) {
    return run(async () => {
      await movePlans(ids, toDateStr(new Date()));
      const target = scope === 'week' ? 'tuần này' : 'hôm nay';
      if (alive) showToast(`Đã chuyển ${ids.length} kế hoạch sang ${target}.`, 'success');
    });
  }

  /** After midnight, moves on only if the current day or week was being shown. */
  function followToday() {
    const today = toDateStr(new Date());
    if (today === lastToday) return;
    const showedCurrent = scope === 'week'
      ? getWeekStartStr(anchorDate) === getWeekStartStr(lastToday)
      : anchorDate === lastToday;
    if (showedCurrent) anchorDate = today;
    lastToday = today;
  }

  async function refresh() {
    const seq = ++refreshSeq;
    const latest = await listPlans();
    if (!alive || seq !== refreshSeq) return;
    plans = latest;
    for (const id of drafts.keys()) {
      if (!plans.some((p) => p.id === id)) drafts.delete(id);
    }
    followToday();
    render();
  }

  async function run(action) {
    try {
      await action();
    } catch (err) {
      console.error('[planner]', err);
      if (alive) showToast(err?.message || 'Không thể lưu thay đổi.', 'error');
    }
    // Also after failures, so controls snap back to the stored state
    await refresh();
  }

  function openModal(html) {
    modalOpener = document.activeElement;
    modalHost.innerHTML = html;
    canClose = createCloseGuard(() => readFields(modalHost), showToast);
    modalHost.querySelector('[data-autofocus]')?.focus();
  }

  function closeModal() {
    if (!modalHost.firstElementChild) return;
    modalHost.innerHTML = '';
    editingId = null;
    if (modalOpener?.isConnected) modalOpener.focus({ preventScroll: true });
    modalOpener = null;
  }

  function updateDateHint() {
    const form = modalHost.querySelector('form');
    if (!form) return;
    const { scope: scopeField, targetDate } = form.elements;
    role('date-hint').textContent = scopeField.value === 'week' && isValidDateStr(targetDate.value)
      ? formatWeekRange(targetDate.value)
      : '';
  }

  function openPlanModal(plan) {
    openModal(renderPlanModal(plan, { scope, targetDate: anchorDate }));
    editingId = plan ? plan.id : null;
    updateDateHint();
  }

  async function savePlan(form) {
    const submitBtn = form.querySelector('[type="submit"]');
    if (submitBtn.disabled) return;
    const fields = new FormData(form);
    const payload = {
      title: fields.get('title'),
      scope: fields.get('scope'),
      targetDate: fields.get('targetDate'),
      priority: fields.get('priority'),
      status: fields.get('status'),
    };
    const lines = fields.get('checklist').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const id = editingId;

    submitBtn.disabled = true;
    try {
      let saved;
      if (id) {
        saved = await updatePlan(id, payload);
        for (const line of lines) await addChecklistItem(id, line);
      } else {
        saved = await createPlan({ ...payload, checklist: lines });
      }
      if (!alive) return;
      // Follow the plan to its period so the saved card is always visible
      const samePeriod = saved.scope === scope
        && saved.targetDate === (scope === 'week' ? getWeekStartStr(anchorDate) : anchorDate);
      if (!samePeriod) {
        scope = saved.scope;
        anchorDate = saved.targetDate;
      }
      closeModal();
      showToast(id ? 'Đã cập nhật kế hoạch.' : 'Đã thêm kế hoạch.', 'success');
      await refresh();
    } catch (err) {
      console.error('[planner] save error:', err);
      if (!alive || !form.isConnected) return;
      const errorEl = role('form-error');
      errorEl.textContent = err?.message || 'Không thể lưu kế hoạch.';
      errorEl.hidden = false;
      submitBtn.disabled = false;
    }
  }

  function shiftDate(direction) {
    anchorDate = addDays(anchorDate, direction * (scope === 'week' ? 7 : 1));
    render();
  }

  function onClick(ev) {
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    const { action, planId, itemId } = btn.dataset;
    const plan = planId ? plans.find((p) => p.id === planId) : null;
    // The list moves up after the first click, so the second of a double click would hit the next plan
    if (ev.detail > 1 && btn.closest('.unfinished-card')) return;

    switch (action) {
      case 'set-scope':
        scope = btn.dataset.scope;
        render();
        break;
      case 'prev':
        shiftDate(-1);
        break;
      case 'next':
        shiftDate(1);
        break;
      case 'today':
        anchorDate = toDateStr(new Date());
        render();
        break;
      case 'create-plan':
        openPlanModal(null);
        break;
      case 'edit-plan':
        if (plan) openPlanModal(plan);
        break;
      case 'delete-plan':
        if (plan) openModal(renderDeleteModal(plan));
        break;
      case 'confirm-delete':
        closeModal();
        void run(async () => {
          await deletePlan(planId);
          drafts.delete(planId);
          if (alive) showToast('Đã xóa kế hoạch.', 'success');
        });
        break;
      case 'move-plan':
        void moveToCurrent([planId]);
        break;
      case 'move-all':
        void moveToCurrent(Array.from(groupsEl.querySelectorAll('[data-action="move-plan"]'), (el) => el.dataset.planId));
        break;
      case 'finish-plan':
        void run(() => setPlanStatus(planId, 'done'));
        break;
      case 'delete-item':
        void run(() => deleteChecklistItem(planId, itemId));
        break;
      case 'close-modal':
        closeModal();
        break;
      default:
        break;
    }
  }

  function onChange(ev) {
    const el = ev.target;
    if (modalHost.contains(el)) {
      updateDateHint();
      return;
    }
    const { change, planId, itemId } = el.dataset;
    if (change === 'toggle-item') {
      void run(() => toggleChecklistItem(planId, itemId));
    } else if (change === 'set-status') {
      void run(() => setPlanStatus(planId, el.value));
    }
  }

  function onInput(ev) {
    const planId = ev.target.dataset.draft;
    if (planId) drafts.set(planId, ev.target.value);
  }

  function onSubmit(ev) {
    ev.preventDefault();
    const form = ev.target;
    if (form.dataset.submit === 'save-plan') {
      void savePlan(form);
      return;
    }
    if (form.dataset.submit !== 'add-item') return;
    const { planId } = form.dataset;
    const input = form.elements.text;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    drafts.delete(planId);
    void run(async () => {
      try {
        await addChecklistItem(planId, text);
      } catch (err) {
        if (!drafts.get(planId)) drafts.set(planId, text);
        throw err;
      }
    });
  }

  function onKeydown(ev) {
    if (ev.key !== 'Escape' || ev.repeat || ev.isComposing || !modalHost.firstElementChild) return;
    if (canClose({ byEscape: true })) closeModal();
  }

  const { signal } = listeners;
  container.addEventListener('click', onClick, { signal });
  container.addEventListener('change', onChange, { signal });
  container.addEventListener('input', onInput, { signal });
  container.addEventListener('submit', onSubmit, { signal });
  document.addEventListener('keydown', onKeydown, { signal });

  function unmount() {
    alive = false;
    listeners.abort();
    container.innerHTML = '';
  }

  try {
    await refresh();
  } catch (err) {
    unmount();
    throw err;
  }

  return { refresh, unmount, addNew: () => openPlanModal(null), canLeave: () => !modalHost.firstElementChild || canClose() };
}
