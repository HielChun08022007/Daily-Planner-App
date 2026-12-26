'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/** Subscribes without exposing the IPC event object to the page; returns an unsubscribe function. */
function listen(channel, callback) {
  const handler = (_event, ...args) => callback(...args);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld('desktopApi', {
  isDesktop: true,
  storageGet: (keys) => ipcRenderer.invoke('storage:get', keys),
  storageSet: (entries) => ipcRenderer.invoke('storage:set', entries),
  /** cb(changes, changedKeys) */
  onStorageChanged: (cb) => listen('storage:changed', cb),
  sendMessage: (msg) => ipcRenderer.invoke('runtime:message', msg),
  /** cb(hash) */
  onNavigate: (cb) => listen('app:navigate', cb),
  /** cb({ entityType, entityId, title, message, occurrenceKey, defaultSnoozeMin }) */
  onReminderAlert: (cb) => listen('app:reminder-alert', cb),
  getAutoStart: () => ipcRenderer.invoke('app:get-autostart'),
  setAutoStart: (enabled) => ipcRenderer.invoke('app:set-autostart', Boolean(enabled)),
  getAppInfo: () => ipcRenderer.invoke('app:get-info'),
  openDataFolder: () => ipcRenderer.invoke('app:open-data-folder'),
  /** Resolves to { ok, canceled, filePath?, filename?, error? } */
  exportBackupFile: (payload, filename) => ipcRenderer.invoke('app:export-backup-file', payload, filename),
  /** reason: 'import' | 'clear' | 'seed'. Resolves to { ok, filePath?, filename?, error? } */
  saveAutoBackup: (reason = 'import') => ipcRenderer.invoke('app:save-auto-backup', reason),
  /** Resolves to [{ filename, kind, mtimeMs }], newest first; kind is null for unknown files */
  listBackups: () => ipcRenderer.invoke('app:list-backups'),
  /** Resolves to { ok, text?, error? } */
  readBackup: (filename) => ipcRenderer.invoke('app:read-backup', filename),
  /** Resolves to { corruptFilePath, backupsDir, recentBackups } or null */
  getRecoveryInfo: () => ipcRenderer.invoke('app:get-recovery-info'),
  dismissRecoveryInfo: () => ipcRenderer.invoke('app:dismiss-recovery-info'),
  /** cb({ corruptFilePath, backupsDir, recentBackups }) */
  onRecoveryWarning: (cb) => listen('app:recovery-warning', cb),
});
