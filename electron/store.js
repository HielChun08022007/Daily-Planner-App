'use strict';

// Pure Node module: must never import `electron` so it can be unit-tested directly.
const fs = require('fs');
const path = require('path');

const SCHEMA_VERSION = 1;

const STORAGE_KEYS = Object.freeze({
  TASKS: 'tasks',
  PLANS: 'plans',
  EXPENSES: 'expenses',
  BUDGET: 'budget',
  SCHEDULE: 'schedule',
  SETTINGS: 'settings',
  META: '_meta',
});

const ALL_KEYS = Object.freeze(Object.values(STORAGE_KEYS));

// Backup file format shared with app/src/shared/backup-utils.js
const BACKUP_APP_ID = 'personal-productivity-suite';
const BACKUP_KEYS = Object.freeze(ALL_KEYS.filter((key) => key !== STORAGE_KEYS.META));
// Per kind, so that repeated imports cannot push out the daily snapshots
const MAX_BACKUPS_PER_KIND = 7;

// Mirrors DEFAULT_PERIOD_TABLE in app/src/shared/constants.js
const DEFAULT_PERIOD_TABLE = Object.freeze([
  { period: 1, start: '06:00', end: '06:50' },
  { period: 2, start: '07:00', end: '07:50' },
  { period: 3, start: '08:00', end: '08:50' },
  { period: 4, start: '09:00', end: '09:50' },
  { period: 5, start: '10:00', end: '10:50' },
  { period: 6, start: '11:00', end: '11:50' },
  { period: 7, start: '12:00', end: '12:50' },
  { period: 8, start: '13:00', end: '13:50' },
  { period: 9, start: '14:00', end: '14:50' },
  { period: 10, start: '15:00', end: '15:50' },
  { period: 11, start: '16:00', end: '16:50' },
  { period: 12, start: '17:00', end: '17:50' },
]);

function createDefaultData() {
  return {
    [STORAGE_KEYS.TASKS]: [],
    [STORAGE_KEYS.PLANS]: [],
    [STORAGE_KEYS.EXPENSES]: [],
    [STORAGE_KEYS.BUDGET]: {
      dailyLimitVnd: 0,
      monthlyLimitVnd: 0,
      warnThresholdPct: 80,
      categoryLimits: {},
    },
    [STORAGE_KEYS.SCHEDULE]: {
      mode: 'periods',
      semester: { name: '', week1Monday: null, totalWeeks: 22, holidays: [] },
      periodTable: DEFAULT_PERIOD_TABLE.map((p) => ({ ...p })),
      items: [],
      events: [],
    },
    [STORAGE_KEYS.SETTINGS]: {
      language: 'vi',
      currency: 'VND',
      theme: 'system',
      defaultSnoozeMin: 10,
      defaultRemindBeforeMin: 15,
      silentNotifications: false,
      quietHours: {
        enabled: false,
        start: '23:00',
        end: '06:30',
      },
      minimizeToTray: true,
      lastBackupAt: null,
    },
    [STORAGE_KEYS.META]: {
      schemaVersion: SCHEMA_VERSION,
      firedKeys: {},
      activeNotifications: {},
      autoStartPrompted: false,
    },
  };
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

/** True when `val` is the same container type (array / object) as the default for that key. */
function hasExpectedType(def, val) {
  return Array.isArray(def) ? Array.isArray(val) : isPlainObject(val);
}

/** Recursively fills missing or wrongly typed containers; extra fields are preserved. */
function fillDefaults(def, val) {
  if (val === undefined) return def;
  if (Array.isArray(def)) return Array.isArray(val) ? val : def;
  if (!isPlainObject(def)) return val;
  if (!isPlainObject(val)) return def;
  const out = { ...val };
  for (const key of Object.keys(def)) out[key] = fillDefaults(def[key], val[key]);
  return out;
}

function writeJsonAtomic(targetPath, value) {
  const tmpPath = `${targetPath}.tmp`;
  try {
    // `flush` fsyncs before the rename, so a power cut cannot leave an empty file
    fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), { encoding: 'utf8', flush: true });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // The original error is the one worth reporting
    }
    throw err;
  }
}

function formatLocalDate(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatLocalTime(d) {
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');
}

/** Every `.json` snapshot in `backupsDir`, newest first; empty when the folder is missing or unreadable. */
function listRecentBackups(backupsDir) {
  let names;
  try {
    names = fs.readdirSync(backupsDir);
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[store] could not list backups:', err);
    return [];
  }
  const backups = [];
  for (const filename of names) {
    if (!filename.endsWith('.json')) continue;
    const backupPath = path.join(backupsDir, filename);
    try {
      const stat = fs.statSync(backupPath);
      if (stat.isFile()) backups.push({ filename, filePath: backupPath, mtimeMs: stat.mtimeMs });
    } catch (err) {
      console.error('[store] could not read backup:', backupPath, err);
    }
  }
  return backups.sort((a, b) => b.mtimeMs - a.mtimeMs || b.filename.localeCompare(a.filename));
}

/** `auto-2026-12-24.json` -> `auto`; null for files this app did not name. */
function getBackupKind(filename) {
  return /^([a-z-]+)-\d{4}-\d{2}-\d{2}(-\d+)*\.json$/.exec(filename)?.[1] ?? null;
}

function createStore(filePath) {
  const backupsDir = path.join(path.dirname(filePath), 'backups');
  const listeners = new Set();
  const keyQueues = new Map();
  let recoveryInfo = null;

  function persist(nextData) {
    writeJsonAtomic(filePath, nextData);
  }

  function recordRecovery(corruptFilePath) {
    recoveryInfo = { corruptFilePath, backupsDir, recentBackups: listRecentBackups(backupsDir) };
  }

  function load() {
    let text;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      // Other read errors (locked, no permission) must surface: defaults would overwrite real data
      if (err.code !== 'ENOENT') throw err;
      const fresh = createDefaultData();
      persist(fresh);
      return fresh;
    }

    const defaults = createDefaultData();
    const backupPath = `${filePath}.corrupt-${Date.now()}`;
    let parsed;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
      if (!isPlainObject(parsed)) throw new Error('root is not an object');
    } catch (err) {
      console.error(`[store] corrupt data file, backed up to ${backupPath}:`, err.message);
      fs.renameSync(filePath, backupPath);
      recordRecovery(backupPath);
      persist(defaults);
      return defaults;
    }

    const badKeys = ALL_KEYS.filter((k) => parsed[k] !== undefined && !hasExpectedType(defaults[k], parsed[k]));
    if (badKeys.length > 0) {
      console.error(`[store] invalid keys reset (${badKeys.join(', ')}), original copied to ${backupPath}`);
      fs.copyFileSync(filePath, backupPath);
      recordRecovery(backupPath);
    }
    return Object.fromEntries(ALL_KEYS.map((k) => [k, fillDefaults(defaults[k], parsed[k])]));
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let data = load();

  /** Writes the current data as an importable backup, then prunes older backups of the same kind. */
  function writeSnapshot(filename) {
    const snapshotPath = path.join(backupsDir, filename);
    fs.mkdirSync(backupsDir, { recursive: true });
    writeJsonAtomic(snapshotPath, {
      app: BACKUP_APP_ID,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      data: Object.fromEntries(BACKUP_KEYS.map((key) => [key, data[key]])),
    });

    // The new snapshot is always kept, even if a clock change makes it look older than the others
    const kind = getBackupKind(filename);
    const others = listRecentBackups(backupsDir)
      .filter((backup) => backup.filename !== filename && getBackupKind(backup.filename) === kind);
    for (const backup of others.slice(MAX_BACKUPS_PER_KIND - 1)) {
      try {
        fs.rmSync(backup.filePath, { force: true });
      } catch (err) {
        console.error('[store] could not prune backup:', backup.filePath, err);
      }
    }
    return { ok: true, filePath: snapshotPath, filename };
  }

  /** Throws when the snapshot cannot be written. */
  function saveRollingSnapshot(prefix = 'auto') {
    const now = new Date();
    const base = `${prefix}-${formatLocalDate(now)}-${formatLocalTime(now)}`;
    let filename = `${base}.json`;
    for (let ms = now.getMilliseconds(); fs.existsSync(path.join(backupsDir, filename)); ms += 1) {
      filename = `${base}-${String(ms).padStart(3, '0')}.json`;
    }
    return writeSnapshot(filename);
  }

  /** Does nothing when today's snapshot exists. Throws when it cannot be written. */
  function saveDailySnapshot() {
    const hasUserData = data.tasks.length || data.plans.length || data.expenses.length || data.schedule.items.length
      || (data.schedule.events && data.schedule.events.length);
    if (recoveryInfo || !hasUserData) return;
    const filename = `auto-${formatLocalDate(new Date())}.json`;
    if (!fs.existsSync(path.join(backupsDir, filename))) writeSnapshot(filename);
  }

  try {
    saveDailySnapshot();
  } catch (err) {
    // A failed backup must not prevent the app from starting
    console.error('[store] daily snapshot failed:', err);
  }

  /** Returns clones of the requested keys (all keys when omitted); unknown keys are ignored. */
  function get(keys) {
    let wanted = ALL_KEYS;
    if (typeof keys === 'string') wanted = [keys];
    else if (Array.isArray(keys)) wanted = keys;
    const out = {};
    for (const key of wanted) {
      if (ALL_KEYS.includes(key)) out[key] = structuredClone(data[key]);
    }
    return out;
  }

  /** Synchronous: persists first, then commits to memory, so a failed write changes nothing. */
  function set(entries) {
    if (!isPlainObject(entries)) throw new TypeError('store.set expects an object');
    const defaults = createDefaultData();
    const accepted = {};
    for (const key of ALL_KEYS) {
      if (!Object.hasOwn(entries, key) || entries[key] === undefined) continue;
      if (!hasExpectedType(defaults[key], entries[key])) {
        throw new TypeError(`store.set: invalid value for "${key}"`);
      }
      accepted[key] = structuredClone(entries[key]);
    }
    const changedKeys = Object.keys(accepted);
    if (changedKeys.length === 0) return {};

    const previous = data;
    const next = { ...previous, ...accepted };
    persist(next);
    data = next;

    for (const listener of [...listeners]) {
      try {
        const changes = {};
        for (const key of changedKeys) {
          changes[key] = {
            oldValue: structuredClone(previous[key]),
            newValue: structuredClone(accepted[key]),
          };
        }
        listener(changes, [...changedKeys]);
      } catch (err) {
        console.error('[store] listener error:', err);
      }
    }
    return structuredClone(accepted);
  }

  /** Serialized read-modify-write per key. Returning `undefined` from the updater skips the write. */
  function updateKey(key, updaterFn) {
    if (!ALL_KEYS.includes(key)) return Promise.reject(new TypeError(`Unknown store key "${key}"`));
    const run = (keyQueues.get(key) || Promise.resolve()).then(async () => {
      let updated = updaterFn(get([key])[key]);
      // Only yield for async updaters: a sync one stays atomic with respect to direct set() calls
      if (typeof updated?.then === 'function') updated = await updated;
      if (updated !== undefined) set({ [key]: updated });
      return get([key])[key];
    });
    const settled = run.then(() => {}, () => {});
    keyQueues.set(key, settled);
    void settled.then(() => {
      if (keyQueues.get(key) === settled) keyQueues.delete(key);
    });
    return run;
  }

  function onChange(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    get,
    set,
    updateKey,
    onChange,
    getFilePath: () => filePath,
    saveRollingSnapshot,
    saveDailySnapshot,
    /** Newest first. */
    listBackups: () => listRecentBackups(backupsDir)
      .map(({ filename, mtimeMs }) => ({ filename, kind: getBackupKind(filename), mtimeMs })),
    /** Only reads files returned by `listBackups`, so a name can never point outside the folder. */
    readBackup(filename) {
      const backup = listRecentBackups(backupsDir).find((item) => item.filename === filename);
      if (!backup) throw new Error('Không tìm thấy bản sao lưu này.');
      return fs.readFileSync(backup.filePath, 'utf8');
    },
    /** `{ corruptFilePath, backupsDir, recentBackups }` when data was reset on startup, else null. */
    getRecoveryInfo: () => structuredClone(recoveryInfo),
    clearRecoveryInfo: () => {
      recoveryInfo = null;
    },
  };
}

module.exports = {
  createStore,
  createDefaultData,
  writeJsonAtomic,
  STORAGE_KEYS,
  ALL_KEYS,
  SCHEMA_VERSION,
};
