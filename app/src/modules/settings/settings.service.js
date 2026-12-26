import { MSG_TYPES, STORAGE_KEYS } from '../../shared/constants.js';
import { buildBackupPayload, triggerJsonDownload, validateBackupPayload } from '../../shared/backup-utils.js';
import { toDateStr, toTimeStr } from '../../shared/date-utils.js';
import { createDefaultData, createDemoData } from '../../shared/schema.js';
import { getAll, getKey, isDesktopContext, sendRuntimeMessage, setMany, updateKey } from '../../shared/storage.js';

export async function getSettings() {
  return getKey(STORAGE_KEYS.SETTINGS);
}

export async function saveSettings(patch = {}) {
  return updateKey(STORAGE_KEYS.SETTINGS, (current) => ({
    ...current,
    ...patch,
    quietHours: { ...current.quietHours, ...patch.quietHours },
  }));
}

export async function triggerForceReconcile() {
  return sendRuntimeMessage({ type: MSG_TYPES.FORCE_RECONCILE });
}

export async function sendTestNotification() {
  return sendRuntimeMessage({ type: MSG_TYPES.TEST_NOTIFICATION });
}

/** Resolves to `{ ok: false, canceled: true }` when the user closes the desktop save dialog. */
export async function exportBackup() {
  const payload = buildBackupPayload(await getAll());
  let filename = `backup-${toDateStr(new Date())}.json`;
  if (isDesktopContext() && typeof window.desktopApi?.exportBackupFile === 'function') {
    const res = await window.desktopApi.exportBackupFile(payload, filename);
    if (res?.canceled) return { ok: false, canceled: true };
    if (!res?.ok) throw new Error(res?.error || 'Không thể lưu tệp sao lưu.');
    filename = res.filename || filename;
  } else {
    triggerJsonDownload(payload, filename);
  }
  const settings = await saveSettings({ lastBackupAt: Date.now() });
  return { ok: true, filename, lastBackupAt: settings.lastBackupAt };
}

/** Validates only; storage is never modified. */
export function previewBackupFromText(jsonText) {
  const { ok, error, data, summary } = validateBackupPayload(jsonText);
  return ok ? { ok: true, data, summary } : { ok: false, error };
}

async function downloadAutoBackup() {
  const payload = buildBackupPayload(await getAll());
  const now = new Date();
  triggerJsonDownload(payload, `auto-backup-before-import-${toDateStr(now)}-${toTimeStr(now).replace(':', '')}.json`);
}

/** `validatedData` must be the `data` returned by previewBackupFromText(). */
export async function applyValidatedBackup(validatedData, { autoBackup = true } = {}) {
  let backupFile;
  if (autoBackup) {
    try {
      if (isDesktopContext() && typeof window.desktopApi?.saveAutoBackup === 'function') {
        const bRes = await window.desktopApi.saveAutoBackup();
        if (!bRes?.ok) {
          return {
            ok: false,
            error: bRes?.error || 'Không thể tự lưu bản sao lưu trước khi khôi phục. Dữ liệu hiện tại giữ nguyên.',
          };
        }
        backupFile = bRes.filename;
      } else {
        await downloadAutoBackup();
      }
    } catch (err) {
      // Without the safety copy the user asked for, nothing may be overwritten
      return {
        ok: false,
        error: `Không thể tạo bản sao lưu tự động: ${err?.message || String(err)}. Dữ liệu hiện tại không thay đổi.`,
      };
    }
  }

  try {
    await setMany(validatedData);
  } catch (err) {
    return { ok: false, error: `Không thể ghi dữ liệu: ${err?.message || String(err)}` };
  }
  const reconcile = await triggerForceReconcile();
  return { ok: true, autoBackedUp: Boolean(autoBackup), backupFile, reconcile };
}

export async function importBackupFromText(jsonText) {
  const preview = previewBackupFromText(jsonText);
  if (!preview.ok) return preview;

  const res = await applyValidatedBackup(preview.data, { autoBackup: false });
  if (!res.ok) return res;
  return { ok: true, summary: preview.summary, reconcile: res.reconcile };
}

/** Desktop only. Throws when the copy cannot be saved, so the caller never replaces unsaved data. */
async function saveBackupBeforeReplace(reason) {
  if (!isDesktopContext()) return undefined;
  const res = await window.desktopApi.saveAutoBackup(reason);
  if (!res?.ok) {
    console.error('[settings] backup before replace failed:', res?.error);
    throw new Error('Không thể tự lưu bản sao lưu nên dữ liệu hiện tại được giữ nguyên.');
  }
  return res.filename;
}

export async function seedDemoData() {
  const backupFile = await saveBackupBeforeReplace('seed');
  await setMany(createDemoData());
  const reconcile = await triggerForceReconcile();
  return { ok: true, backupFile, reconcile };
}

export async function clearAllData() {
  const backupFile = await saveBackupBeforeReplace('clear');
  await setMany(createDefaultData());
  const reconcile = await triggerForceReconcile();
  return { ok: true, backupFile, reconcile };
}

/** Automatic backups kept by the desktop app, newest first. */
export async function listAutoBackups() {
  return window.desktopApi.listBackups();
}

/** Same result shape as previewBackupFromText(); storage is never modified. */
export async function previewAutoBackup(filename) {
  const res = await window.desktopApi.readBackup(filename);
  if (!res?.ok) {
    console.error('[settings] read backup failed:', res?.error);
    return { ok: false, error: 'Không đọc được bản sao lưu này.' };
  }
  return previewBackupFromText(res.text);
}
