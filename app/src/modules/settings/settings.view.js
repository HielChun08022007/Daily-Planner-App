import { formatViDate, isValidTimeStr, toTimeStr } from '../../shared/date-utils.js';
import { applyTheme, escapeHtml } from '../../shared/format-utils.js';
import { isDesktopContext } from '../../shared/storage.js';
import {
  applyValidatedBackup,
  clearAllData,
  exportBackup,
  getSettings,
  listAutoBackups,
  previewAutoBackup,
  previewBackupFromText,
  saveSettings,
  seedDemoData,
  sendTestNotification,
} from './settings.service.js';

const THEME_LABELS = Object.freeze({
  system: 'Theo hệ thống',
  light: 'Sáng',
  dark: 'Tối',
});

const CONFIRMATIONS = Object.freeze({
  seed: {
    title: 'Nạp dữ liệu mẫu?',
    text: 'Dữ liệu mẫu sẽ thay thế toàn bộ dữ liệu và cài đặt hiện tại. Hãy xuất backup trước nếu bạn cần giữ lại.',
    desktopText: 'Dữ liệu mẫu sẽ thay thế toàn bộ dữ liệu và cài đặt hiện tại. Bản hiện tại được tự lưu vào danh sách “Bản sao lưu tự động” để bạn có thể khôi phục.',
    button: 'Nạp dữ liệu mẫu',
    buttonClass: 'btn-primary',
    success: 'Đã nạp dữ liệu mẫu.',
    run: seedDemoData,
  },
  clear: {
    title: 'Xóa toàn bộ dữ liệu?',
    text: 'Nhắc việc, kế hoạch, chi tiêu, lịch học và cài đặt sẽ bị xóa vĩnh viễn. Hãy xuất backup trước nếu bạn cần giữ lại.',
    desktopText: 'Nhắc việc, kế hoạch, chi tiêu, lịch học và cài đặt sẽ bị xóa. Bản hiện tại được tự lưu vào danh sách “Bản sao lưu tự động” để bạn có thể khôi phục.',
    button: 'Xóa toàn bộ',
    buttonClass: 'btn-danger',
    success: 'Đã xóa toàn bộ dữ liệu.',
    run: clearAllData,
  },
});

const BACKUP_KIND_LABELS = Object.freeze({
  auto: 'Tự động hằng ngày',
  'before-import': 'Trước khi khôi phục',
  'before-clear': 'Trước khi xóa toàn bộ dữ liệu',
  'before-seed': 'Trước khi nạp dữ liệu mẫu',
});

function formatTimestamp(timestamp) {
  const date = new Date(timestamp);
  return `${toTimeStr(date)} – ${formatViDate(date)}`;
}

function formatLastBackup(timestamp) {
  return timestamp ? formatTimestamp(timestamp) : 'Chưa sao lưu lần nào';
}

function renderAutoBackups(backups) {
  if (backups.length === 0) return '<li class="backup-empty">Chưa có bản sao lưu tự động nào.</li>';
  return backups.map(({ filename, kind, mtimeMs }) => {
    const label = BACKUP_KIND_LABELS[kind] || filename;
    const time = formatTimestamp(mtimeMs);
    return `
      <li class="backup-item">
        <div class="backup-info">
          <div class="tabular-nums">${escapeHtml(time)}</div>
          <div class="backup-kind">${escapeHtml(label)}</div>
        </div>
        <button type="button" class="btn btn-sm" data-action="restore-backup" data-filename="${escapeHtml(filename)}" aria-label="${escapeHtml(`Khôi phục bản ${time}`)}" data-lockable>Khôi phục</button>
      </li>`;
  }).join('');
}

function renderConfirmModal(key, isDesktop) {
  const conf = CONFIRMATIONS[key];
  return `
    <div class="modal-backdrop">
      <div class="modal-dialog" role="alertdialog" aria-modal="true" aria-labelledby="settings-modal-title" aria-describedby="settings-modal-desc">
        <div class="modal-header">
          <h2 class="modal-title" id="settings-modal-title">${escapeHtml(conf.title)}</h2>
        </div>
        <p class="confirm-text" id="settings-modal-desc">${escapeHtml(isDesktop ? conf.desktopText : conf.text)}</p>
        <div class="modal-footer">
          <button type="button" class="btn" data-action="close-modal" data-autofocus>Hủy</button>
          <button type="button" class="btn ${conf.buttonClass}" data-action="confirm" data-confirm="${escapeHtml(key)}">${escapeHtml(conf.button)}</button>
        </div>
      </div>
    </div>`;
}

function summaryParts({ tasks, plans, expenses, scheduleItems }) {
  return [`${tasks} nhắc việc`, `${plans} kế hoạch`, `${expenses} giao dịch`, `${scheduleItems} môn học`];
}

function renderImportModal(fileName, summary, isDesktop) {
  const autoBackupLabel = isDesktop
    ? 'Tự lưu bản sao lưu hiện tại vào thư mục backups trước khi ghi đè'
    : 'Tự tải bản sao lưu hiện tại trước khi ghi đè';
  return `
    <div class="modal-backdrop">
      <div class="modal-dialog" role="alertdialog" aria-modal="true" aria-labelledby="settings-modal-title" aria-describedby="settings-modal-desc">
        <div class="modal-header">
          <h2 class="modal-title" id="settings-modal-title">Khôi phục từ bản sao lưu?</h2>
        </div>
        <div id="settings-modal-desc">
          <p class="confirm-text">Tệp <strong class="import-filename">${escapeHtml(fileName)}</strong> chứa:</p>
          <ul class="import-summary tabular-nums">
            ${summaryParts(summary).map((part) => `<li>${escapeHtml(part)}</li>`).join('')}
          </ul>
          <p class="confirm-text">Dữ liệu và cài đặt trong tệp sẽ thay thế toàn bộ dữ liệu hiện tại.</p>
        </div>
        <label class="check-row import-auto-backup">
          <input type="checkbox" data-role="auto-backup" checked />
          <span>${escapeHtml(autoBackupLabel)}</span>
        </label>
        <div class="modal-footer">
          <button type="button" class="btn" data-action="close-modal" data-autofocus>Hủy</button>
          <button type="button" class="btn btn-danger" data-action="confirm-import">Xác nhận khôi phục</button>
        </div>
      </div>
    </div>`;
}

const PAGE_HTML = `
  <header class="page-header">
    <div>
      <h1 class="page-title">Cài đặt &amp; Backup</h1>
      <p class="page-subtitle">Thay đổi được lưu tự động trên thiết bị này.</p>
    </div>
  </header>
  <div class="settings-sections">
    <section class="card" aria-labelledby="settings-appearance">
      <h2 class="section-title" id="settings-appearance">Giao diện</h2>
      <div class="pill-group" role="group" aria-labelledby="settings-appearance">
        ${Object.entries(THEME_LABELS)
          .map(([value, label]) => `<button type="button" class="pill-btn" data-action="set-theme" data-theme-value="${value}">${escapeHtml(label)}</button>`)
          .join('')}
      </div>
    </section>

    <section class="card" aria-labelledby="settings-notifications">
      <h2 class="section-title" id="settings-notifications">Thông báo</h2>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label" for="settings-snooze">Thời gian báo lại mặc định (phút)</label>
          <input class="input" id="settings-snooze" type="number" min="1" max="120" step="1" data-setting="defaultSnoozeMin" />
        </div>
        <div class="form-group">
          <label class="form-label" for="settings-remind">Nhắc trước mặc định (phút)</label>
          <input class="input" id="settings-remind" type="number" min="0" max="1440" step="1" data-setting="defaultRemindBeforeMin" />
        </div>
      </div>
      <label class="check-row">
        <input type="checkbox" data-setting="silentNotifications" />
        <span>Thông báo im lặng (không phát âm thanh)</span>
      </label>
      <label class="check-row">
        <input type="checkbox" data-setting="quietEnabled" />
        <span>Bật khung giờ yên lặng</span>
      </label>
      <div class="form-row quiet-hours">
        <div class="form-group">
          <label class="form-label" for="settings-quiet-start">Bắt đầu</label>
          <input class="input" id="settings-quiet-start" type="time" data-setting="quietStart" />
        </div>
        <div class="form-group">
          <label class="form-label" for="settings-quiet-end">Kết thúc</label>
          <input class="input" id="settings-quiet-end" type="time" data-setting="quietEnd" />
        </div>
      </div>
      <button type="button" class="btn" data-action="test-notification" data-lockable>Gửi thông báo thử</button>
    </section>

    <section class="card" aria-labelledby="settings-backup">
      <h2 class="section-title" id="settings-backup">Sao lưu &amp; Khôi phục (JSON)</h2>
      <p class="section-desc">Sao lưu gần nhất: <strong class="tabular-nums" data-role="last-backup"></strong></p>
      <div class="action-row">
        <button type="button" class="btn btn-primary" data-action="export" data-lockable>Xuất JSON backup</button>
        <label class="btn file-btn">
          <span>Nhập JSON backup</span>
          <input type="file" accept=".json,application/json" data-role="import-file" data-lockable />
        </label>
      </div>
      <p class="section-hint">Khi tệp hợp lệ, dữ liệu trong tệp sẽ thay thế toàn bộ dữ liệu hiện tại.</p>
      <div class="banner" data-role="banner" aria-live="polite" hidden></div>
    </section>

    <section class="card" aria-labelledby="settings-data">
      <h2 class="section-title" id="settings-data">Dữ liệu mẫu &amp; Đặt lại</h2>
      <p class="section-desc" data-role="reset-desc">Cả hai thao tác đều thay thế dữ liệu hiện tại và không thể hoàn tác.</p>
      <div class="action-row">
        <button type="button" class="btn" data-action="ask" data-confirm="seed" data-lockable>Nạp dữ liệu mẫu</button>
        <button type="button" class="btn btn-danger" data-action="ask" data-confirm="clear" data-lockable>Xóa toàn bộ dữ liệu</button>
      </div>
    </section>
  </div>
  <div data-role="modal-host"></div>`;

const DESKTOP_CARD_HTML = `
  <section class="card" aria-labelledby="settings-desktop">
    <h2 class="section-title" id="settings-desktop">Ứng dụng Windows (Desktop)</h2>
    <label class="check-row">
      <input type="checkbox" data-setting="autoStart" disabled />
      <span>Tự khởi động cùng Windows</span>
    </label>
    <label class="check-row">
      <input type="checkbox" data-setting="minimizeToTray" />
      <span>Thu nhỏ xuống khay hệ thống (System Tray) khi bấm X</span>
    </label>
    <div class="data-path-row">
      <div class="data-path-info">
        <div class="form-label">Tệp dữ liệu</div>
        <code class="data-path" data-role="data-path">Đang tải...</code>
      </div>
      <button type="button" class="btn" data-action="open-data-folder">Mở thư mục dữ liệu</button>
    </div>
  </section>`;

const AUTO_BACKUPS_HTML = `
  <div class="auto-backups" data-role="auto-backups">
    <h3 class="auto-backups-title" id="settings-auto-backups">Bản sao lưu tự động</h3>
    <p class="section-desc">Ứng dụng tự lưu mỗi ngày một lần và trước khi thay thế dữ liệu, giữ 7 bản gần nhất của mỗi loại.</p>
    <ul class="backup-list" data-role="backup-list" aria-labelledby="settings-auto-backups"></ul>
  </div>`;

export async function mount(container, ctx) {
  const { showToast } = ctx;
  const isDesktop = isDesktopContext();
  const listeners = new AbortController();
  let alive = true;
  let busy = false;
  let refreshSeq = 0;
  let modalOpener = null;
  let pendingImport = null;

  container.innerHTML = PAGE_HTML;
  if (isDesktop) {
    container.querySelector('.settings-sections').insertAdjacentHTML('afterbegin', DESKTOP_CARD_HTML);
    container.querySelector('[data-role="banner"]').insertAdjacentHTML('afterend', AUTO_BACKUPS_HTML);
    container.querySelector('[data-role="reset-desc"]').textContent =
      'Cả hai thao tác đều thay thế dữ liệu hiện tại. Bản cũ được tự lưu trước để có thể khôi phục.';
  }

  const role = (name) => container.querySelector(`[data-role="${name}"]`);
  const field = (name) => container.querySelector(`[data-setting="${name}"]`);
  const modalHost = role('modal-host');

  // Never overwrite a field the user is still typing in
  function fillInput(name, value) {
    const input = field(name);
    if (input !== document.activeElement) input.value = String(value);
  }

  function renderThemeButtons(theme) {
    for (const btn of container.querySelectorAll('[data-action="set-theme"]')) {
      const active = btn.dataset.themeValue === theme;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  async function refresh() {
    const seq = ++refreshSeq;
    const settings = await getSettings();
    if (!alive || seq !== refreshSeq) return;

    renderThemeButtons(settings.theme);
    fillInput('defaultSnoozeMin', settings.defaultSnoozeMin);
    fillInput('defaultRemindBeforeMin', settings.defaultRemindBeforeMin);
    field('silentNotifications').checked = settings.silentNotifications;
    field('quietEnabled').checked = settings.quietHours.enabled;
    fillInput('quietStart', settings.quietHours.start);
    fillInput('quietEnd', settings.quietHours.end);
    field('quietStart').disabled = !settings.quietHours.enabled;
    field('quietEnd').disabled = !settings.quietHours.enabled;
    role('last-backup').textContent = formatLastBackup(settings.lastBackupAt);
    if (isDesktop) field('minimizeToTray').checked = settings.minimizeToTray;
  }

  function reportError(err, fallback) {
    console.error('[settings]', err);
    if (alive) showToast(err?.message || fallback, 'error');
  }

  async function loadAutoStart() {
    const input = field('autoStart');
    try {
      const enabled = await window.desktopApi.getAutoStart();
      input.checked = Boolean(enabled);
      input.disabled = false;
    } catch (err) {
      reportError(err, 'Không đọc được trạng thái tự khởi động.');
    }
  }

  async function loadDataPath() {
    const pathEl = role('data-path');
    try {
      const info = await window.desktopApi.getAppInfo();
      pathEl.textContent = info?.dataFilePath || 'Không xác định';
    } catch (err) {
      pathEl.textContent = 'Không xác định';
      reportError(err, 'Không đọc được thông tin ứng dụng.');
    }
  }

  async function loadAutoBackups() {
    try {
      const backups = await listAutoBackups();
      if (alive) role('backup-list').innerHTML = renderAutoBackups(backups);
    } catch (err) {
      reportError(err, 'Không đọc được danh sách bản sao lưu.');
    }
  }

  /** After a corrupt data file the user comes here to restore, so show the backups right away. */
  async function revealBackupsAfterRecovery() {
    try {
      const recovery = await window.desktopApi.getRecoveryInfo();
      if (alive && recovery) role('auto-backups').scrollIntoView({ block: 'center' });
    } catch (err) {
      console.error('[settings] could not read recovery info:', err);
    }
  }

  async function setAutoStart(input) {
    const wanted = input.checked;
    input.disabled = true;
    try {
      await window.desktopApi.setAutoStart(wanted);
      // Read back the real state: Windows may refuse the change
      const actual = Boolean(await window.desktopApi.getAutoStart());
      input.checked = actual;
      if (!alive) return;
      if (actual === wanted) {
        showToast(actual ? 'Đã bật tự khởi động cùng Windows.' : 'Đã tắt tự khởi động cùng Windows.', 'success');
      } else {
        showToast('Không thay đổi được cài đặt tự khởi động.', 'error');
      }
    } catch (err) {
      input.checked = !wanted;
      reportError(err, 'Không thay đổi được cài đặt tự khởi động.');
    } finally {
      input.disabled = false;
    }
  }

  async function openDataFolder() {
    try {
      await window.desktopApi.openDataFolder();
    } catch (err) {
      reportError(err, 'Không mở được thư mục dữ liệu.');
    }
  }

  async function save(patch) {
    let saved = null;
    try {
      saved = await saveSettings(patch);
    } catch (err) {
      reportError(err, 'Không thể lưu cài đặt.');
    }
    await refresh();
    return saved;
  }

  // Import, export, seed and clear all touch the whole store, so only one may run at a time
  async function runLocked(action) {
    if (busy) return;
    busy = true;
    const controls = Array.from(container.querySelectorAll('[data-lockable]'));
    for (const el of controls) el.disabled = true;
    try {
      await action();
    } catch (err) {
      reportError(err, 'Thao tác không thành công.');
    } finally {
      busy = false;
      for (const el of controls) el.disabled = false;
    }
  }

  async function syncAfterReplace() {
    const settings = await getSettings();
    applyTheme(settings.theme);
    await refresh();
    if (isDesktop && alive) await loadAutoBackups();
  }

  function setBanner(type, title, detail) {
    const banner = role('banner');
    if (!banner) return;
    const titleEl = document.createElement('strong');
    titleEl.textContent = title;
    const detailEl = document.createElement('div');
    detailEl.textContent = detail;
    banner.className = `banner banner-${type}`;
    banner.replaceChildren(titleEl, detailEl);
    banner.hidden = false;
  }

  function closeModal() {
    if (!modalHost.firstElementChild) return;
    modalHost.innerHTML = '';
    pendingImport = null;
    if (modalOpener?.isConnected) modalOpener.focus({ preventScroll: true });
    modalOpener = null;
  }

  function openConfirm(key) {
    modalOpener = document.activeElement;
    modalHost.innerHTML = renderConfirmModal(key, isDesktop);
    modalHost.querySelector('[data-autofocus]').focus();
  }

  function openImportConfirm(pending, opener) {
    modalOpener = opener;
    pendingImport = pending;
    modalHost.innerHTML = renderImportModal(pending.fileName, pending.summary, isDesktop);
    modalHost.querySelector('[data-autofocus]').focus();
  }

  async function setTheme(theme) {
    applyTheme(theme);
    renderThemeButtons(theme);
    const saved = await save({ theme });
    if (!saved) await syncAfterReplace();
  }

  async function testNotification() {
    const res = await sendTestNotification();
    if (!alive) return;
    if (res?.previewMode) {
      showToast('Bạn đang ở chế độ xem trước. Thông báo chỉ hoạt động sau khi Load unpacked tiện ích trong Chrome/Edge.', 'warning');
    } else if (res?.ok) {
      showToast('Đã gửi thông báo thử.', 'success');
    } else {
      showToast(`Không gửi được thông báo thử: ${res?.error || 'lỗi không xác định'}`, 'error');
    }
  }

  async function runExport() {
    const res = await exportBackup();
    if (!alive) return;
    if (res?.canceled) {
      showToast('Đã hủy xuất bản sao lưu.', 'info');
      return;
    }
    showToast(`Đã xuất ${res.filename}.`, 'success');
    await refresh();
  }

  async function previewImport(file) {
    let text;
    try {
      text = await file.text();
    } catch (err) {
      console.error('[settings] read file error:', err);
      setBanner('error', 'Không đọc được tệp', 'Dữ liệu hiện tại không thay đổi.');
      return;
    }
    if (!alive) return;
    const res = previewBackupFromText(text);
    if (!res.ok) {
      setBanner('error', `Không thể nhập “${file.name}”`, `${res.error} Dữ liệu hiện tại không thay đổi.`);
      return;
    }
    role('banner').hidden = true;
    openImportConfirm({ fileName: file.name, data: res.data, summary: res.summary }, role('import-file'));
  }

  async function previewAutoRestore(btn) {
    const { filename } = btn.dataset;
    const res = await previewAutoBackup(filename);
    if (!alive) return;
    if (!res.ok) {
      setBanner('error', `Không thể khôi phục “${filename}”`, `${res.error} Dữ liệu hiện tại không thay đổi.`);
      return;
    }
    role('banner').hidden = true;
    openImportConfirm({ fileName: filename, data: res.data, summary: res.summary }, btn);
  }

  async function runImport({ fileName, data, summary }, autoBackup) {
    const res = await applyValidatedBackup(data, { autoBackup });
    if (!alive) return;
    if (!res.ok) {
      setBanner('error', `Không thể khôi phục “${fileName}”`, res.error);
      showToast('Khôi phục không thành công.', 'error');
      return;
    }
    let backupNote = '';
    if (res.backupFile) backupNote = ` Đã tự lưu bản cũ (${res.backupFile}) trong thư mục backups.`;
    else if (res.autoBackedUp) backupNote = ' Đã tải xuống bản sao lưu dữ liệu cũ.';
    setBanner('success', `Đã khôi phục “${fileName}”`, `${summaryParts(summary).join(', ')}.${backupNote}`);
    showToast(`Đã khôi phục dữ liệu.${backupNote}`, 'success');
    await syncAfterReplace();
  }

  async function runConfirmed(key) {
    const conf = CONFIRMATIONS[key];
    const res = await conf.run();
    if (!alive) return;
    role('banner').hidden = true;
    const backupNote = res.backupFile ? ' Bản cũ nằm trong danh sách “Bản sao lưu tự động”.' : '';
    showToast(`${conf.success}${backupNote}`, 'success');
    await syncAfterReplace();
  }

  async function saveNumber(input) {
    const submitted = input.value;
    if (submitted.trim() === '') return; // restored on focusout
    const name = input.dataset.setting;
    const saved = await save({ [name]: Number(submitted) });
    // Show the clamped value even though the field may still have focus
    if (saved && alive && input.value === submitted) input.value = String(saved[name]);
  }

  function onClick(ev) {
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    switch (btn.dataset.action) {
      case 'set-theme':
        void setTheme(btn.dataset.themeValue);
        break;
      case 'test-notification':
        void runLocked(testNotification);
        break;
      case 'open-data-folder':
        void openDataFolder();
        break;
      case 'export':
        void runLocked(runExport);
        break;
      case 'restore-backup':
        void runLocked(() => previewAutoRestore(btn));
        break;
      case 'ask':
        openConfirm(btn.dataset.confirm);
        break;
      case 'confirm': {
        const key = btn.dataset.confirm;
        closeModal();
        void runLocked(() => runConfirmed(key));
        break;
      }
      case 'confirm-import': {
        const pending = pendingImport;
        const autoBackup = role('auto-backup').checked;
        closeModal();
        if (pending) void runLocked(() => runImport(pending, autoBackup));
        break;
      }
      case 'close-modal':
        closeModal();
        break;
      default:
        break;
    }
  }

  function onChange(ev) {
    const input = ev.target;
    if (input.dataset.role === 'import-file') {
      const file = input.files?.[0];
      if (!file) return;
      void runLocked(() => previewImport(file)).finally(() => {
        input.value = ''; // allow picking the same file again
      });
      return;
    }
    switch (input.dataset.setting) {
      case 'defaultSnoozeMin':
      case 'defaultRemindBeforeMin':
        void saveNumber(input);
        break;
      case 'autoStart':
        void setAutoStart(input);
        break;
      case 'minimizeToTray':
        void save({ minimizeToTray: input.checked });
        break;
      case 'silentNotifications':
        void save({ silentNotifications: input.checked });
        break;
      case 'quietEnabled':
        void save({ quietHours: { enabled: input.checked } });
        break;
      case 'quietStart':
      case 'quietEnd':
        // A half-typed time reports an empty value; it is restored on focusout
        if (isValidTimeStr(input.value)) {
          const key = input.dataset.setting === 'quietStart' ? 'start' : 'end';
          void save({ quietHours: { [key]: input.value } });
        }
        break;
      default:
        break;
    }
  }

  function onFocusOut(ev) {
    const input = ev.target;
    if (input.matches('input[type="number"], input[type="time"]') && !input.value) {
      refresh().catch((err) => reportError(err, 'Không thể tải cài đặt.'));
    }
  }

  function onKeydown(ev) {
    if (ev.key === 'Escape') closeModal();
  }

  const { signal } = listeners;
  container.addEventListener('click', onClick, { signal });
  container.addEventListener('change', onChange, { signal });
  container.addEventListener('focusout', onFocusOut, { signal });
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

  if (isDesktop && alive) {
    void loadAutoStart();
    void loadDataPath();
    void loadAutoBackups().then(revealBackupsAfterRecovery);
  }

  return { refresh, unmount };
}
