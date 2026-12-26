'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  Notification,
  powerMonitor,
  protocol,
  shell,
} = require('electron');
const { createStore, writeJsonAtomic } = require('./store');
const { createScheduler } = require('./scheduler');
const { createAppTray } = require('./tray');

const APP_ID = 'com.trolyhoctap.desktop';
const APP_TITLE = 'Trợ Lý Học Tập';
const APP_ORIGIN = 'app://local';
const DASHBOARD_URL = `${APP_ORIGIN}/src/dashboard/dashboard.html`;
const HIDDEN_FLAG = '--hidden';
const MAX_LIVE_NOTIFICATIONS = 50;
const DAILY_BACKUP_CHECK_MS = 30 * 60_000;
const CLOSE_TIMEOUT_MS = 5000;
const AUTO_BACKUP_REASONS = ['import', 'clear', 'seed'];

const appRoot = path.join(__dirname, '..', 'app');
const iconsDir = path.join(appRoot, 'assets', 'icons');
const appIconPath = path.join(iconsDir, 'icon.ico');
const toastIconPath = path.join(iconsDir, 'icon128.png');

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
});

let store = null;
let scheduler = null;
let appTray = null;
let dailyBackupTimer = null;
let mainWindow = null;
let isQuitting = false;
let isAskingToQuit = false;
let rendererReady = false;
let pendingMessages = [];
// Keeps toasts referenced: a garbage-collected Notification loses its click handler
const liveNotifications = new Map();

app.setAppUserModelId(APP_ID);
// Vietnamese formats for native date/time inputs; only effective before the app is ready
app.commandLine.appendSwitch('lang', 'vi-VN');
// Chromium closes a page that is busy for half a second without asking about unsaved input; see closeTimer
app.commandLine.appendSwitch('disable-hang-monitor');
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// ---------------------------------------------------------------- app:// protocol

/** Maps an app:// URL to a file inside `appRoot`, or null when it points anywhere else. */
function resolveAppFile(requestUrl) {
  let pathname;
  try {
    const url = new URL(requestUrl);
    if (url.host !== 'local') return null;
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  // Backslashes, drive letters / NTFS streams and NUL never occur in our own URLs
  if (/[\\:\0]/.test(pathname)) return null;

  const filePath = path.resolve(appRoot, `.${pathname}`);
  const relative = path.relative(appRoot, filePath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return filePath;
}

async function handleAppRequest(request) {
  const filePath = resolveAppFile(request.url);
  if (!filePath) return new Response('Forbidden', { status: 403 });
  if (!fs.existsSync(filePath)) return new Response('Not found', { status: 404 });
  try {
    return await net.fetch(pathToFileURL(filePath).toString());
  } catch (err) {
    console.error('[main] failed to serve app resource:', filePath, err);
    return new Response('Not found', { status: 404 });
  }
}

// ---------------------------------------------------------------- window

function createMainWindow({ hidden = false } = {}) {
  rendererReady = false;
  const win = new BrowserWindow({
    width: 1220,
    height: 800,
    minWidth: 920,
    minHeight: 620,
    show: false,
    backgroundColor: '#0b1120',
    title: APP_TITLE,
    icon: appIconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win;
  win.removeMenu();

  const ensureShown = () => {
    if (!hidden && !win.isDestroyed() && !win.isVisible()) {
      win.show();
    }
  };
  const showTimer = hidden ? null : setTimeout(ensureShown, 1500);

  win.once('ready-to-show', () => {
    if (showTimer) clearTimeout(showTimer);
    ensureShown();
  });
  win.webContents.on('did-finish-load', () => {
    if (showTimer) clearTimeout(showTimer);
    rendererReady = true;
    ensureShown();
    const queued = pendingMessages;
    pendingMessages = [];
    for (const [channel, payload] of queued) win.webContents.send(channel, payload);
    const recoveryInfo = store.getRecoveryInfo();
    if (recoveryInfo) win.webContents.send('app:recovery-warning', recoveryInfo);
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error('[main] did-fail-load:', errorCode, errorDescription, validatedURL);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[main] render-process-gone:', details);
  });

  // The preload bridge must only ever be available to our own pages
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${APP_ORIGIN}/`)) event.preventDefault();
  });

  let closeTimer = null;
  win.on('close', (event) => {
    if (isAskingToQuit) {
      event.preventDefault();
      isQuitting = false;
      showMainWindow();
      return;
    }
    if (closeTimer) {
      event.preventDefault(); // the page has not answered the first request yet
      return;
    }
    if (isQuitting || store.get(['settings']).settings.minimizeToTray === false) {
      // A page that hangs never answers whether it may be closed
      closeTimer = setTimeout(() => win.destroy(), CLOSE_TIMEOUT_MS);
      return;
    }
    event.preventDefault();
    win.hide();
    showTrayHintOnce();
  });
  // Fired when the page holds unsaved input, see onBeforeUnload in dashboard.js
  win.webContents.on('will-prevent-unload', () => {
    clearTimeout(closeTimer);
    closeTimer = null;
    isQuitting = false;
    askToQuit().catch((err) => console.error('[main] quit question failed:', err));
  });
  win.on('session-end', () => {
    isQuitting = true;
  });
  win.on('closed', () => {
    if (showTimer) clearTimeout(showTimer);
    clearTimeout(closeTimer);
    if (mainWindow === win) mainWindow = null;
  });

  win.loadURL(DASHBOARD_URL).catch((err) => console.error('[main] failed to load dashboard:', err));
}

function showMainWindow() {
  if (!store) return;
  if (!mainWindow) createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function askToQuit() {
  isAskingToQuit = true;
  showMainWindow();
  try {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: APP_TITLE,
      message: 'Còn nội dung chưa lưu',
      detail: 'Nếu thoát bây giờ, phần bạn đang gõ sẽ mất.',
      buttons: ['Ở lại', 'Thoát, không lưu'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response === 1) mainWindow.destroy(); // the last window: the app quits
  } finally {
    isAskingToQuit = false;
  }
}

/** Delivers to the dashboard, queueing until its first load has finished. */
function sendToRenderer(channel, payload) {
  if (mainWindow && rendererReady) mainWindow.webContents.send(channel, payload);
  else pendingMessages.push([channel, payload]);
}

function openTab(hash) {
  showMainWindow();
  sendToRenderer('app:navigate', hash);
}

// ---------------------------------------------------------------- notifications

function showToast({ key, title, message, silent, onClick }) {
  if (!Notification.isSupported()) {
    console.warn('[main] notifications are not supported on this system');
    return;
  }
  const toast = new Notification({ title, body: message, icon: toastIconPath, silent });
  toast.on('click', () => {
    liveNotifications.delete(key);
    onClick();
  });
  toast.on('failed', (_event, error) => {
    liveNotifications.delete(key);
    console.error('[main] notification failed:', error);
  });

  // Not released on 'close': a toast moved to the Action Center can still be clicked
  liveNotifications.set(key, toast);
  if (liveNotifications.size > MAX_LIVE_NOTIFICATIONS) {
    liveNotifications.delete(liveNotifications.keys().next().value);
  }
  toast.show();
}

function notifyReminder({ entityType, entityId, title, message, occurrenceKey, silent, isTest }) {
  showToast({
    key: occurrenceKey,
    title,
    message,
    silent,
    onClick: () => {
      openTab(entityType === 'schedule' ? '#schedule' : '#tasks');
      // The in-app banner acts on one entity, which the grouped summary does not have
      if (isTest || entityType === 'summary' || (entityType === 'task' && !entityId)) return;
      sendToRenderer('app:reminder-alert', {
        entityType,
        entityId,
        title,
        message,
        occurrenceKey,
        defaultSnoozeMin: store.get(['settings']).settings.defaultSnoozeMin,
      });
    },
  });
}

/** Shown once per installation; the flag lives in `_meta` next to the other bookkeeping. */
function showTrayHintOnce() {
  if (store.get(['_meta'])._meta.trayHintShown) return;
  store
    .updateKey('_meta', (meta) => ({ ...meta, trayHintShown: true }))
    .catch((err) => console.error('[main] could not save tray hint flag:', err));
  showToast({
    key: 'tray-hint',
    title: `${APP_TITLE} vẫn đang chạy`,
    message: 'Ứng dụng đã thu nhỏ xuống khay hệ thống để tiếp tục nhắc việc. Chuột phải vào biểu tượng và chọn "Thoát hẳn" để tắt.',
    silent: true,
    onClick: showMainWindow,
  });
}

function sendTestNotification() {
  scheduler.sendTestNotification().catch((err) => console.error('[main] test notification failed:', err));
}

// ---------------------------------------------------------------- auto-start

function getLoginItemTarget() {
  return {
    // The portable build runs from a temp folder that is deleted on exit; register the real .exe
    path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    // In development execPath is the bare electron.exe, which needs the project path
    args: app.isPackaged ? [HIDDEN_FLAG] : [`"${app.getAppPath()}"`, HIDDEN_FLAG],
  };
}

function getAutoStart() {
  // Windows only reports a match when queried with the same path and args it was registered with
  return app.getLoginItemSettings(getLoginItemTarget()).openAtLogin;
}

function setAutoStart(enabled) {
  const target = getLoginItemTarget();
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: target.path,
    args: enabled ? target.args : [],
  });
  return getAutoStart();
}

// ---------------------------------------------------------------- IPC

async function handleRuntimeMessage(msg) {
  switch (msg?.type) {
    case 'TEST_NOTIFICATION':
      await scheduler.sendTestNotification();
      return { ok: true };
    case 'FORCE_RECONCILE':
      await scheduler.checkNow();
      return { ok: true };
    case 'MARK_TASK_DONE':
    case 'SNOOZE_TASK': {
      const found = msg.type === 'MARK_TASK_DONE'
        ? await scheduler.markTaskDone(msg.taskId)
        : await scheduler.snoozeTask(msg.taskId, msg.minutes);
      return found ? { ok: true } : { ok: false, error: 'Không tìm thấy công việc.' };
    }
    default:
      return { ok: false, error: `Loại thông điệp không được hỗ trợ: ${msg?.type}` };
  }
}

const FILE_ERROR_MESSAGES = Object.freeze({
  ENOENT: 'Không tìm thấy thư mục hoặc ổ đĩa đã chọn.',
  EACCES: 'Không có quyền ghi vào vị trí này. Hãy chọn thư mục khác.',
  EPERM: 'Không có quyền ghi vào vị trí này. Hãy chọn thư mục khác.',
  EROFS: 'Ổ đĩa này chỉ cho phép đọc. Hãy chọn nơi lưu khác.',
  ENOSPC: 'Ổ đĩa đã đầy. Hãy giải phóng dung lượng rồi thử lại.',
  EBUSY: 'Tệp đang được chương trình khác sử dụng. Hãy đóng chương trình đó rồi thử lại.',
});

/** The raw error is only useful in the log. */
function describeSaveError(err) {
  return FILE_ERROR_MESSAGES[err?.code] || 'Không thể ghi tệp. Hãy thử lại hoặc chọn nơi lưu khác.';
}

/** Reduces a renderer-supplied name to a plain, valid Windows file name ending in `.json`. */
function toSafeJsonFilename(suggested) {
  const name = path.basename(String(suggested || '')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  if (!name) return 'backup.json';
  return name.toLowerCase().endsWith('.json') ? name : `${name}.json`;
}

async function exportBackupFile(payload, suggestedFilename) {
  try {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Xuất bản sao lưu JSON',
      defaultPath: path.join(app.getPath('documents'), toSafeJsonFilename(suggestedFilename)),
      filters: [{ name: 'JSON Backup', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    writeJsonAtomic(filePath, payload);
    return { ok: true, canceled: false, filePath, filename: path.basename(filePath) };
  } catch (err) {
    console.error('[main] backup export failed:', err);
    return { ok: false, canceled: false, error: `Chưa xuất được bản sao lưu. ${describeSaveError(err)}` };
  }
}

function saveAutoBackup(reason) {
  try {
    return store.saveRollingSnapshot(`before-${AUTO_BACKUP_REASONS.includes(reason) ? reason : 'import'}`);
  } catch (err) {
    console.error('[main] auto-backup failed:', err);
    return { ok: false, error: 'Không thể tự lưu bản sao lưu nên dữ liệu hiện tại được giữ nguyên.' };
  }
}

function readBackup(filename) {
  try {
    return { ok: true, text: store.readBackup(filename) };
  } catch (err) {
    console.error('[main] could not read backup:', filename, err);
    return { ok: false, error: err?.message || String(err) };
  }
}

/** The app can stay in the tray for days, so the snapshot made at startup is not enough. */
function saveDailyBackup() {
  try {
    store.saveDailySnapshot();
  } catch (err) {
    console.error('[main] daily backup failed:', err);
  }
}

function registerIpcHandlers() {
  ipcMain.handle('storage:get', (_event, keys) => store.get(keys));
  ipcMain.handle('storage:set', (_event, entries) => store.set(entries));
  ipcMain.handle('runtime:message', async (_event, msg) => {
    try {
      return await handleRuntimeMessage(msg);
    } catch (err) {
      console.error('[main] runtime message failed:', msg?.type, err);
      return { ok: false, error: err?.message || String(err) };
    }
  });
  ipcMain.handle('app:get-autostart', () => getAutoStart());
  ipcMain.handle('app:set-autostart', (_event, enabled) => setAutoStart(Boolean(enabled)));
  ipcMain.handle('app:get-info', () => ({
    name: APP_TITLE,
    version: app.getVersion(),
    electronVersion: process.versions.electron,
    platform: process.platform,
    isPackaged: app.isPackaged,
    dataFilePath: store.getFilePath(),
  }));
  ipcMain.handle('app:open-data-folder', () => {
    shell.showItemInFolder(store.getFilePath());
    return { ok: true };
  });
  ipcMain.handle('app:export-backup-file', (_event, payload, suggestedFilename) => (
    exportBackupFile(payload, suggestedFilename)
  ));
  ipcMain.handle('app:save-auto-backup', (_event, reason) => saveAutoBackup(reason));
  ipcMain.handle('app:list-backups', () => store.listBackups());
  ipcMain.handle('app:read-backup', (_event, filename) => readBackup(filename));
  ipcMain.handle('app:get-recovery-info', () => store.getRecoveryInfo());
  ipcMain.handle('app:dismiss-recovery-info', () => {
    store.clearRecoveryInfo();
    return { ok: true };
  });
}

// ---------------------------------------------------------------- lifecycle

function startApp() {
  // Removes the default Electron menu together with its DevTools / reload shortcuts
  Menu.setApplicationMenu(null);
  protocol.handle('app', handleAppRequest);

  store = createStore(path.join(app.getPath('userData'), 'data.json'));
  store.onChange((changes, changedKeys) => {
    mainWindow?.webContents.send('storage:changed', changes, changedKeys);
  });

  scheduler = createScheduler({
    store,
    notify: notifyReminder,
    onReminderFired: (payload) => sendToRenderer('app:reminder-alert', payload),
    onBadgeUpdate: (counts) => appTray?.updateCounts(counts),
  });

  registerIpcHandlers();
  appTray = createAppTray({
    iconPath: appIconPath,
    onShowWindow: showMainWindow,
    onNavigate: openTab,
    onTestNotification: sendTestNotification,
    onQuit: () => app.quit(),
  });
  createMainWindow({ hidden: process.argv.includes(HIDDEN_FLAG) });

  powerMonitor.on('resume', () => {
    saveDailyBackup();
    scheduler.checkNow().catch((err) => console.error('[main] check after resume failed:', err));
  });
  scheduler.start();
  dailyBackupTimer = setInterval(saveDailyBackup, DAILY_BACKUP_CHECK_MS);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
  app.on('before-quit', () => {
    isQuitting = true;
  });
  // Only reached when closing is not redirected to the tray
  app.on('window-all-closed', () => app.quit());
  app.on('quit', () => {
    clearInterval(dailyBackupTimer);
    scheduler?.stop();
    appTray?.destroy();
  });

  app.whenReady().then(startApp).catch((err) => {
    console.error('[main] startup failed:', err);
    dialog.showErrorBox(APP_TITLE, `Không thể khởi động ứng dụng.\n\n${err?.message || err}`);
    app.exit(1);
  });
}
