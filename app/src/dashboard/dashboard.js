import { ALL_STORAGE_KEYS, STORAGE_KEYS } from '../shared/constants.js';
import { formatViDate, getIsoWeekday, parseLocalDateTime, toDateStr } from '../shared/date-utils.js';
import { applyTheme, escapeHtml, formatVnd } from '../shared/format-utils.js';
import { getAll, getKey, isDesktopContext, sendRuntimeMessage, subscribe, updateKey } from '../shared/storage.js';
import { getEffectiveEntriesForDate } from '../modules/schedule/schedule.service.js';
import { isTaskDoneToday } from '../modules/tasks/tasks.service.js';

const ROUTES = Object.freeze({
  '#tasks': { key: 'tasks', loader: () => import('../modules/tasks/tasks.view.js') },
  '#planner': { key: 'planner', loader: () => import('../modules/planner/planner.view.js') },
  '#expenses': { key: 'expenses', loader: () => import('../modules/expenses/expenses.view.js') },
  '#schedule': { key: 'schedule', loader: () => import('../modules/schedule/schedule.view.js') },
  '#settings': { key: 'settings', loader: () => import('../modules/settings/settings.view.js') },
});

const mainEl = document.getElementById('app-main');
const toastContainer = document.getElementById('toast-container');
const TIME_CHECK_MS = 60_000;
const navLinks = Array.from(document.querySelectorAll('#sidebar-nav .nav-item'));

let activeTab = null;
let activeHandle = null;
let mountSeq = 0;
/** The current page's entry in the window's history. */
let historyKey = window.navigation.currentEntry.key;
/** Modules of the pages opened so far, by hash. */
const loadedViews = new Map();

function showToast(message, type = 'info') {
  if (!toastContainer) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = String(message ?? '');
  toastContainer.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3200);
}

/** False, with a notice to the user, while a dialog on the current page holds unsaved input. */
function canLeavePage() {
  return activeHandle?.canLeave?.() !== false;
}

/** Stays on the page and returns false while a dialog there holds unsaved input. */
function navigate(tabHash) {
  const normalized = ROUTES[tabHash] ? tabHash : '#tasks';
  if (normalized !== activeTab && !canLeavePage()) return false;
  if (window.location.hash !== normalized) {
    window.location.hash = normalized;
  } else {
    void renderRoute(normalized);
  }
  return true;
}

function updateActiveNav(tabHash) {
  for (const link of navLinks) {
    link.classList.toggle('active', link.dataset.tab === tabHash);
  }
}

async function updateSidebarSummary() {
  const dateEl = document.getElementById('sidebar-date');
  if (dateEl) dateEl.textContent = formatViDate(new Date());

  const data = await getAll();
  const today = toDateStr(new Date());
  const now = Date.now();
  const todayIso = getIsoWeekday(today);

  const tasks = data[STORAGE_KEYS.TASKS] || [];
  let pendingCount = 0;
  let overdueCount = 0;
  for (const t of tasks) {
    if (t.kind === 'daily_habit') {
      const isDayOff = t.repeat === 'weekdays' && todayIso > 5;
      if (!isDayOff && t.lastCompletedDate !== today) pendingCount++;
    } else if (t.status !== 'done') {
      pendingCount++;
      const due = t.dueAt ? parseLocalDateTime(t.dueAt) : null;
      if (due && due.getTime() < now) overdueCount++;
    }
  }

  const expenses = data[STORAGE_KEYS.EXPENSES] || [];
  let todaySpent = 0;
  for (const e of expenses) {
    if (e.type === 'expense' && e.date === today) todaySpent += e.amount;
  }

  const todayClasses = getEffectiveEntriesForDate(data[STORAGE_KEYS.SCHEDULE], today).length;

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setText('sum-pending-tasks', String(pendingCount));
  setText('sum-overdue-tasks', String(overdueCount));
  setText('sum-today-spent', formatVnd(todaySpent));
  setText('sum-today-classes', String(todayClasses));
}

async function renderRoute(hash) {
  const targetHash = ROUTES[hash] ? hash : '#tasks';
  if (targetHash === activeTab && activeHandle) {
    return;
  }

  const seq = ++mountSeq;
  activeTab = targetHash;
  updateActiveNav(targetHash);

  if (activeHandle && typeof activeHandle.unmount === 'function') {
    try {
      activeHandle.unmount();
    } catch (err) {
      console.error('[dashboard] unmount error:', err);
    }
  }
  activeHandle = null;

  mainEl.innerHTML = '';
  const modContainer = document.createElement('div');
  modContainer.className = `mod-${ROUTES[targetHash].key}`;
  mainEl.appendChild(modContainer);

  try {
    const mod = await ROUTES[targetHash].loader();
    if (seq !== mountSeq) return;
    loadedViews.set(targetHash, mod);
    if (typeof mod.mount !== 'function') {
      throw new Error(`Module ${ROUTES[targetHash].key} thiếu hàm export mount(container, ctx).`);
    }
    const handle = await mod.mount(modContainer, { navigate, showToast });
    if (seq !== mountSeq) {
      if (handle && typeof handle.unmount === 'function') handle.unmount();
      return;
    }
    activeHandle = handle || null;
  } catch (err) {
    if (seq !== mountSeq) return;
    console.error('[dashboard] failed to load route:', targetHash, err);
    mainEl.innerHTML = `<div class="card"><div class="empty-state"><div class="empty-state-title">Không thể tải trang</div><div>${escapeHtml(err?.message || String(err))}</div></div></div>`;
  }
}

let topBar = null;

/**
 * Holds notices and reminder banners. Takes up space above the app shell, so it never covers the
 * workspace, and lives outside #app-main so route changes never remove it.
 */
function getTopBar() {
  if (topBar) return topBar;
  topBar = document.createElement('div');
  topBar.id = 'top-bar';
  Object.assign(topBar.style, {
    position: 'sticky',
    top: '0',
    zIndex: '1100', // above modals (1000), below toasts (1200)
    maxHeight: '50vh',
    overflowY: 'auto',
    background: 'var(--bg)',
  });
  document.body.insertBefore(topBar, document.querySelector('.app-shell'));
  // The sidebar and modals use this to fit in the remaining height
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--top-bar-height', `${topBar.offsetHeight}px`);
  }).observe(topBar);
  return topBar;
}

const MAX_VISIBLE_BANNERS = 2;
const reminderBanners = new Map();
let reminderHost = null;
let reminderOverflow = null;
let showAllBanners = false;

function getReminderHost() {
  if (reminderHost) return reminderHost;
  reminderHost = document.createElement('div');
  reminderHost.id = 'reminder-banner-host';
  Object.assign(reminderHost.style, { display: 'flex', flexDirection: 'column', alignItems: 'center' });
  getTopBar().append(reminderHost);
  return reminderHost;
}

function createReminderOverflow() {
  const bar = document.createElement('div');
  Object.assign(bar.style, { alignItems: 'center', gap: '8px', margin: '2px 0 8px', fontSize: '13px' });
  const text = document.createElement('span');
  const toggleBtn = document.createElement('button');
  toggleBtn.addEventListener('click', () => {
    showAllBanners = !showAllBanners;
    layoutReminderBanners();
  });
  const closeAllBtn = document.createElement('button');
  closeAllBtn.textContent = 'Đóng tất cả';
  closeAllBtn.addEventListener('click', () => {
    for (const banner of reminderBanners.values()) banner.remove();
    reminderBanners.clear();
    layoutReminderBanners();
  });
  for (const btn of [toggleBtn, closeAllBtn]) {
    btn.type = 'button';
    btn.className = 'btn btn-sm';
  }
  bar.append(text, toggleBtn, closeAllBtn);
  return { bar, text, toggleBtn };
}

/** Shows only the newest banners; the others stay behind "Xem tất cả". Call after every change. */
function layoutReminderBanners() {
  const host = getReminderHost();
  if (!reminderOverflow) {
    // Stays last, as banners are prepended; moving it again would drop keyboard focus
    reminderOverflow = createReminderOverflow();
    host.append(reminderOverflow.bar);
  }
  const { bar, text, toggleBtn } = reminderOverflow;

  const banners = Array.from(host.children).filter((el) => el !== bar);
  const extra = Math.max(0, banners.length - MAX_VISIBLE_BANNERS);
  if (extra === 0) showAllBanners = false;
  banners.forEach((banner, i) => {
    banner.style.display = showAllBanners || i < MAX_VISIBLE_BANNERS ? 'flex' : 'none';
  });
  bar.style.display = extra > 0 ? 'flex' : 'none';
  text.textContent = showAllBanners ? `${banners.length} nhắc nhở` : `Còn ${extra} nhắc nhở nữa`;
  toggleBtn.textContent = showAllBanners ? 'Thu gọn' : 'Xem tất cả';
}

function showReminderBanner(payload) {
  if (!payload) return;
  const { entityType, entityId } = payload;
  // One banner per entity: a newer alert replaces the older one
  const key = `${entityType}:${entityId}`;
  reminderBanners.get(key)?.remove();

  const banner = document.createElement('div');
  banner.setAttribute('role', 'alert');
  Object.assign(banner.style, {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px 16px',
    width: 'min(760px, calc(100% - 32px))',
    margin: '6px 0',
    padding: '10px 16px',
    background: 'var(--surface)',
    color: 'var(--text)',
    border: '1px solid var(--border)',
    borderLeft: '4px solid var(--primary)',
    borderRadius: 'var(--radius)',
    boxShadow: 'var(--shadow-md)',
    overflowWrap: 'anywhere',
  });

  const titleEl = document.createElement('div');
  titleEl.style.fontWeight = '700';
  titleEl.textContent = String(payload.title || 'Nhắc nhở');

  const messageEl = document.createElement('div');
  messageEl.style.color = 'var(--text-secondary)';
  messageEl.style.fontSize = '13px';
  messageEl.textContent = String(payload.message ?? '');

  const textEl = document.createElement('div');
  Object.assign(textEl.style, { flex: '1 1 260px', minWidth: '0' });
  textEl.append(titleEl, messageEl);

  const actionsEl = document.createElement('div');
  Object.assign(actionsEl.style, { display: 'flex', flexWrap: 'wrap', gap: '8px' });

  const dismiss = () => {
    banner.remove();
    if (reminderBanners.get(key) === banner) reminderBanners.delete(key);
    layoutReminderBanners();
  };

  const addButton = (label, className, onClick) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn btn-sm ${className}`.trim();
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    actionsEl.appendChild(btn);
    return btn;
  };

  const taskButtons = [];
  const runTaskAction = async (msg, successText) => {
    for (const btn of taskButtons) btn.disabled = true;
    const res = await sendRuntimeMessage(msg);
    if (res?.ok) {
      dismiss();
      showToast(successText, 'success');
      return;
    }
    for (const btn of taskButtons) btn.disabled = false;
    showToast(`Thao tác không thành công: ${res?.error || 'lỗi không xác định'}`, 'error');
  };

  addButton('Mở tab', 'btn-primary', () => {
    if (navigate(entityType === 'schedule' ? '#schedule' : '#tasks')) dismiss();
  });
  // Summaries and alerts without an id have no single task to act on
  if (entityType === 'task' && Boolean(entityId)) {
    const minutes = payload.defaultSnoozeMin || 10;
    taskButtons.push(
      addButton('Hoàn thành', '', () => {
        void runTaskAction({ type: 'MARK_TASK_DONE', taskId: entityId }, 'Đã hoàn thành công việc.');
      }),
      addButton('Báo lại', '', () => {
        void runTaskAction({ type: 'SNOOZE_TASK', taskId: entityId, minutes }, `Sẽ báo lại sau ${minutes} phút.`);
      })
    );
  }
  addButton('Đóng', 'btn-ghost', dismiss);

  banner.append(textEl, actionsEl);
  reminderBanners.set(key, banner);
  getReminderHost().prepend(banner);
  layoutReminderBanners();
}

/** Removes banners of tasks that were completed or deleted elsewhere, e.g. in the task list. */
function dismissHandledBanners(tasks) {
  const openKeys = new Set(tasks.filter((t) => !isTaskDoneToday(t)).map((t) => `task:${t.id}`));
  for (const [key, banner] of reminderBanners) {
    if (!key.startsWith('task:') || openKeys.has(key)) continue;
    banner.remove();
    reminderBanners.delete(key);
    layoutReminderBanners();
  }
}

let noticeHost = null;
let recoveryNotice = null;

function getNoticeHost() {
  if (noticeHost) return noticeHost;
  noticeHost = document.createElement('div');
  noticeHost.id = 'desktop-notice-host';
  getTopBar().prepend(noticeHost);
  return noticeHost;
}

function createNotice({ text, danger = false, buttons }) {
  const notice = document.createElement('div');
  notice.setAttribute('role', danger ? 'alert' : 'status');
  Object.assign(notice.style, {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px 16px',
    padding: '10px 20px',
    background: danger ? 'var(--danger-soft)' : 'var(--primary-soft)',
    color: danger ? 'var(--danger-text)' : 'var(--text)',
    borderBottom: `1px solid var(${danger ? '--danger' : '--primary'})`,
    fontSize: '13px',
  });

  const textEl = document.createElement('div');
  Object.assign(textEl.style, { flex: '1 1 320px', minWidth: '0', overflowWrap: 'anywhere' });
  textEl.textContent = text;

  const actionsEl = document.createElement('div');
  Object.assign(actionsEl.style, { display: 'flex', flexWrap: 'wrap', gap: '8px' });
  for (const { label, className = '', onClick } of buttons) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn btn-sm ${className}`.trim();
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    actionsEl.appendChild(btn);
  }

  notice.append(textEl, actionsEl);
  return notice;
}

async function openDataFolder() {
  try {
    await window.desktopApi.openDataFolder();
  } catch (err) {
    console.error('[dashboard] open data folder failed:', err);
    showToast('Không mở được thư mục dữ liệu.', 'error');
  }
}

function showRecoveryNotice(info) {
  if (!info) return;
  recoveryNotice?.remove();

  const kept = info.corruptFilePath ? ` Bản hỏng đã được giữ lại tại: ${info.corruptFilePath}` : '';
  const notice = createNotice({
    text: `Tệp dữ liệu trước đó bị hỏng nên ứng dụng đã tạo lại dữ liệu mới.${kept}`,
    danger: true,
    buttons: [
      { label: 'Mở thư mục dữ liệu', onClick: () => void openDataFolder() },
      { label: 'Khôi phục backup', onClick: () => navigate('#settings') },
      {
        label: 'Đã hiểu',
        onClick: async () => {
          notice.remove();
          try {
            await window.desktopApi.dismissRecoveryInfo?.();
          } catch (err) {
            console.error('[dashboard] dismiss recovery info failed:', err);
          }
        },
      },
    ],
  });
  recoveryNotice = notice;
  getNoticeHost().prepend(notice);
}

async function loadRecoveryInfo() {
  try {
    showRecoveryNotice(await window.desktopApi.getRecoveryInfo?.());
  } catch (err) {
    console.error('[dashboard] could not read recovery info:', err);
  }
}

async function markAutoStartPrompted() {
  try {
    await updateKey(STORAGE_KEYS.META, (meta) => ({ ...meta, autoStartPrompted: true }));
  } catch (err) {
    console.error('[dashboard] could not save auto-start prompt flag:', err);
  }
}

function showAutoStartNotice() {
  let pending = false;
  const notice = createNotice({
    text: 'Bật tự khởi động cùng Windows để luôn nhận nhắc việc ngay khi mở máy?',
    buttons: [
      {
        label: 'Bật ngay',
        className: 'btn-primary',
        onClick: async () => {
          if (pending) return;
          pending = true;
          try {
            // Resolves to the real state: Windows may refuse the change
            if (!(await window.desktopApi.setAutoStart(true))) throw new Error('auto-start was not enabled');
          } catch (err) {
            console.error('[dashboard] enable auto-start failed:', err);
            showToast('Không bật được tự khởi động cùng Windows.', 'error');
            pending = false;
            return;
          }
          notice.remove();
          showToast('Đã bật tự khởi động cùng Windows.', 'success');
          await markAutoStartPrompted();
        },
      },
      {
        label: 'Để sau',
        className: 'btn-ghost',
        onClick: () => {
          if (pending) return;
          notice.remove();
          void markAutoStartPrompted();
        },
      },
    ],
  });
  getNoticeHost().append(notice);
}

async function maybePromptAutoStart() {
  try {
    const [meta, autoStart] = await Promise.all([
      getKey(STORAGE_KEYS.META),
      window.desktopApi.getAutoStart?.(),
    ]);
    if (!meta?.autoStartPrompted && autoStart === false) showAutoStartNotice();
  } catch (err) {
    console.error('[dashboard] auto-start prompt check failed:', err);
  }
}

async function refreshActiveTab() {
  if (typeof activeHandle?.refresh !== 'function') return;
  try {
    await activeHandle.refresh();
  } catch (err) {
    console.error('[dashboard] refresh error:', err);
  }
}

let summaryDay = toDateStr(new Date());

/** Deadlines become overdue and days change without any storage event. */
async function onTimePassed() {
  if (document.hidden) return;
  try {
    await updateSidebarSummary();
  } catch (err) {
    console.error('[dashboard] summary update failed:', err);
  }
  const today = toDateStr(new Date());
  if (today === summaryDay) return;
  summaryDay = today;
  await refreshActiveTab();
}

/** The back and forward buttons of a mouse change the hash without going through navigate(). */
function onHashChange() {
  const hash = window.location.hash || '#tasks';
  if (hash !== activeTab && !canLeavePage()) {
    window.navigation.traverseTo(historyKey);
    return;
  }
  historyKey = window.navigation.currentEntry.key;
  void renderRoute(hash);
}

/** Holds back quitting while something typed is not saved; the main process then asks the user. */
function onBeforeUnload(ev) {
  const unsavedTab = canLeavePage()
    ? [...loadedViews.keys()].find((hash) => loadedViews.get(hash).hasDraft?.())
    : activeTab;
  if (!unsavedTab) return;
  ev.preventDefault();
  setTimeout(() => navigate(unsavedTab)); // the page the question is about
}

/** Keeps keyboard focus inside the open dialog instead of the page behind it. */
function keepTabInModal(ev) {
  if (ev.key !== 'Tab') return;
  const dialog = document.querySelector('.modal-backdrop .modal-dialog');
  if (!dialog) return;
  const focusable = [...dialog.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
    .filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length > 0);
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (dialog.contains(active) && active !== (ev.shiftKey ? first : last)) return;
  ev.preventDefault();
  (ev.shiftKey ? last : first).focus();
}

/** Ctrl+N does the same as the main "add" button of the current page. */
function addOnCtrlN(ev) {
  if (!ev.ctrlKey || ev.shiftKey || ev.altKey || ev.metaKey || ev.isComposing || ev.key.toLowerCase() !== 'n') return;
  ev.preventDefault();
  if (ev.repeat || document.querySelector('.modal-backdrop')) return;
  activeHandle?.addNew?.();
}

async function init() {
  // Subscribe before any await so early events from the main process are not missed
  if (isDesktopContext()) {
    window.desktopApi.onNavigate((hash) => navigate(hash));
    window.desktopApi.onReminderAlert((payload) => showReminderBanner(payload));
    window.desktopApi.onRecoveryWarning?.((info) => showRecoveryNotice(info));
    void loadRecoveryInfo();
    void maybePromptAutoStart();
  }

  const settings = await getKey(STORAGE_KEYS.SETTINGS);
  applyTheme(settings?.theme || 'system');

  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', async () => {
      const s = await getKey(STORAGE_KEYS.SETTINGS);
      if ((s?.theme || 'system') === 'system') applyTheme('system');
    });
  }

  subscribe(ALL_STORAGE_KEYS, async (_changes, changedKeys) => {
    if (changedKeys.includes(STORAGE_KEYS.SETTINGS)) {
      const s = await getKey(STORAGE_KEYS.SETTINGS);
      applyTheme(s?.theme || 'system');
    }
    if (changedKeys.includes(STORAGE_KEYS.TASKS) && reminderBanners.size > 0) {
      dismissHandledBanners(await getKey(STORAGE_KEYS.TASKS));
    }
    await updateSidebarSummary();

    const businessKeysChanged = changedKeys.some((k) => k !== STORAGE_KEYS.META);
    if (businessKeysChanged) await refreshActiveTab();
  });

  window.addEventListener('hashchange', onHashChange);
  window.addEventListener('beforeunload', onBeforeUnload);
  document.addEventListener('keydown', keepTabInModal);
  document.addEventListener('keydown', addOnCtrlN);
  document.addEventListener('visibilitychange', () => void onTimePassed());
  setInterval(() => void onTimePassed(), TIME_CHECK_MS);

  await updateSidebarSummary();
  await renderRoute(window.location.hash || '#tasks');
}

void init();
