import { BACKUP_KEYS, SCHEMA_VERSION, STORAGE_KEYS } from './constants.js';
import { toDateStr } from './date-utils.js';
import {
  sanitizeBudget,
  sanitizeExpense,
  sanitizePlan,
  sanitizeSchedule,
  sanitizeSettings,
  sanitizeTask,
} from './schema.js';

export function buildBackupPayload(allData) {
  const data = {};
  for (const key of BACKUP_KEYS) {
    data[key] = allData[key];
  }
  return {
    app: 'personal-productivity-suite',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    data,
  };
}

export function validateBackupPayload(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'Tệp không phải JSON hợp lệ.' };
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Cấu trúc tệp backup không hợp lệ.' };
  }

  // Support both wrapped { schemaVersion, data: { ...6 keys } } and direct 6-key root object
  const source = parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
    ? parsed.data
    : parsed;

  if (parsed.schemaVersion !== undefined && Number(parsed.schemaVersion) > SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Phiên bản backup (${parsed.schemaVersion}) mới hơn phiên bản hiện tại (${SCHEMA_VERSION}).`,
    };
  }

  const missing = BACKUP_KEYS.filter((key) => !(key in source));
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Thiếu khóa dữ liệu bắt buộc: ${missing.join(', ')}.`,
    };
  }

  if (!Array.isArray(source[STORAGE_KEYS.TASKS])) {
    return { ok: false, error: 'Khóa "tasks" phải là mảng.' };
  }
  if (!Array.isArray(source[STORAGE_KEYS.PLANS])) {
    return { ok: false, error: 'Khóa "plans" phải là mảng.' };
  }
  if (!Array.isArray(source[STORAGE_KEYS.EXPENSES])) {
    return { ok: false, error: 'Khóa "expenses" phải là mảng.' };
  }
  if (!source[STORAGE_KEYS.BUDGET] || typeof source[STORAGE_KEYS.BUDGET] !== 'object' || Array.isArray(source[STORAGE_KEYS.BUDGET])) {
    return { ok: false, error: 'Khóa "budget" phải là đối tượng.' };
  }
  if (!source[STORAGE_KEYS.SCHEDULE] || typeof source[STORAGE_KEYS.SCHEDULE] !== 'object' || Array.isArray(source[STORAGE_KEYS.SCHEDULE])) {
    return { ok: false, error: 'Khóa "schedule" phải là đối tượng.' };
  }
  if (!source[STORAGE_KEYS.SETTINGS] || typeof source[STORAGE_KEYS.SETTINGS] !== 'object' || Array.isArray(source[STORAGE_KEYS.SETTINGS])) {
    return { ok: false, error: 'Khóa "settings" phải là đối tượng.' };
  }

  const sanitizedTasks = source[STORAGE_KEYS.TASKS].map(sanitizeTask);
  if (sanitizedTasks.some((t) => t === null)) {
    return { ok: false, error: 'Có bản ghi trong "tasks" thiếu tiêu đề hoặc sai định dạng.' };
  }
  const sanitizedPlans = source[STORAGE_KEYS.PLANS].map(sanitizePlan);
  if (sanitizedPlans.some((p) => p === null)) {
    return { ok: false, error: 'Có bản ghi trong "plans" thiếu tiêu đề hoặc sai định dạng.' };
  }
  const sanitizedExpenses = source[STORAGE_KEYS.EXPENSES].map(sanitizeExpense);
  if (sanitizedExpenses.some((e) => e === null)) {
    return { ok: false, error: 'Có bản ghi trong "expenses" sai số tiền (cần số nguyên dương VNĐ).' };
  }

  const cleaned = {
    [STORAGE_KEYS.TASKS]: sanitizedTasks,
    [STORAGE_KEYS.PLANS]: sanitizedPlans,
    [STORAGE_KEYS.EXPENSES]: sanitizedExpenses,
    [STORAGE_KEYS.BUDGET]: sanitizeBudget(source[STORAGE_KEYS.BUDGET]),
    [STORAGE_KEYS.SCHEDULE]: sanitizeSchedule(source[STORAGE_KEYS.SCHEDULE]),
    [STORAGE_KEYS.SETTINGS]: sanitizeSettings(source[STORAGE_KEYS.SETTINGS]),
  };

  return {
    ok: true,
    data: cleaned,
    summary: {
      tasks: cleaned[STORAGE_KEYS.TASKS].length,
      plans: cleaned[STORAGE_KEYS.PLANS].length,
      expenses: cleaned[STORAGE_KEYS.EXPENSES].length,
      scheduleItems: cleaned[STORAGE_KEYS.SCHEDULE].items.length,
    },
  };
}

export function triggerJsonDownload(payload, filename = `backup-${toDateStr(new Date())}.json`) {
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 500);
}
