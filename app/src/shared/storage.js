import { ALL_STORAGE_KEYS } from './constants.js';
import { createDefaultData, createDemoData, sanitizeByKey } from './schema.js';

const LOCAL_PREFIX = 'pps_ext_';
const localListeners = new Set();
const keyQueues = new Map();
let previewSeedChecked = false;

export function isExtensionContext() {
  return typeof chrome !== 'undefined' && Boolean(chrome?.storage?.local);
}

export function isDesktopContext() {
  return Boolean(globalThis.window?.desktopApi?.isDesktop);
}

function getLocalStorageSafe() {
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  return null;
}

function ensurePreviewDemoSeed() {
  if (previewSeedChecked || isExtensionContext()) return;
  previewSeedChecked = true;
  if (typeof window === 'undefined' || !window.location) return;
  const params = new URLSearchParams(window.location.search);
  if (params.get('demo') !== '1') return;

  const ls = getLocalStorageSafe();
  if (!ls) return;
  const alreadyHasData = ALL_STORAGE_KEYS.some((k) => ls.getItem(LOCAL_PREFIX + k) !== null);
  if (alreadyHasData) return;

  const demo = createDemoData();
  for (const [k, v] of Object.entries(demo)) {
    ls.setItem(LOCAL_PREFIX + k, JSON.stringify(v));
  }
}

function cloneValue(val) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(val);
    } catch {
      // fall through to JSON clone
    }
  }
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

function readLocalRaw(keys) {
  ensurePreviewDemoSeed();
  const ls = getLocalStorageSafe();
  const result = {};
  if (!ls) return result;
  for (const key of keys) {
    const raw = ls.getItem(LOCAL_PREFIX + key);
    if (raw !== null) {
      try {
        result[key] = JSON.parse(raw);
      } catch {
        // ignore corrupt key
      }
    }
  }
  return result;
}

function writeLocalRaw(entries) {
  const ls = getLocalStorageSafe();
  const changes = {};
  if (!ls) return changes;
  for (const [key, val] of Object.entries(entries)) {
    let oldValue;
    const prevRaw = ls.getItem(LOCAL_PREFIX + key);
    if (prevRaw !== null) {
      try {
        oldValue = JSON.parse(prevRaw);
      } catch {
        oldValue = undefined;
      }
    }
    ls.setItem(LOCAL_PREFIX + key, JSON.stringify(val));
    changes[key] = { oldValue, newValue: cloneValue(val) };
  }
  for (const fn of localListeners) {
    try {
      fn(changes, 'local');
    } catch (err) {
      console.error('[storage] subscriber error:', err);
    }
  }
  return changes;
}

function fillDefaults(rawObj, keys) {
  const defaults = createDefaultData();
  const out = {};
  for (const key of keys) {
    if (rawObj[key] === undefined) {
      out[key] = cloneValue(defaults[key]);
    } else {
      out[key] = sanitizeByKey(key, rawObj[key]);
    }
  }
  return out;
}

export async function getAll() {
  if (isDesktopContext()) {
    const raw = await window.desktopApi.storageGet(ALL_STORAGE_KEYS);
    return fillDefaults(raw || {}, ALL_STORAGE_KEYS);
  }
  if (isExtensionContext()) {
    const raw = await chrome.storage.local.get(ALL_STORAGE_KEYS);
    return fillDefaults(raw, ALL_STORAGE_KEYS);
  }
  const raw = readLocalRaw(ALL_STORAGE_KEYS);
  return fillDefaults(raw, ALL_STORAGE_KEYS);
}

export async function getKey(key) {
  if (isDesktopContext()) {
    const raw = await window.desktopApi.storageGet([key]);
    return fillDefaults(raw || {}, [key])[key];
  }
  if (isExtensionContext()) {
    const raw = await chrome.storage.local.get([key]);
    return fillDefaults(raw, [key])[key];
  }
  const raw = readLocalRaw([key]);
  return fillDefaults(raw, [key])[key];
}

export async function setKey(key, value) {
  const sanitized = sanitizeByKey(key, value);
  if (isDesktopContext()) {
    await window.desktopApi.storageSet({ [key]: sanitized });
  } else if (isExtensionContext()) {
    await chrome.storage.local.set({ [key]: sanitized });
  } else {
    writeLocalRaw({ [key]: sanitized });
  }
  return cloneValue(sanitized);
}

export async function setMany(obj) {
  const entries = {};
  for (const [key, val] of Object.entries(obj || {})) {
    entries[key] = sanitizeByKey(key, val);
  }
  if (isDesktopContext()) {
    await window.desktopApi.storageSet(entries);
  } else if (isExtensionContext()) {
    await chrome.storage.local.set(entries);
  } else {
    writeLocalRaw(entries);
  }
  return cloneValue(entries);
}

// Per-key serialized queue prevents lost updates on concurrent read-modify-write calls
export function updateKey(key, updaterFn) {
  const prev = keyQueues.get(key) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const current = await getKey(key);
      const updated = await updaterFn(cloneValue(current));
      if (updated === undefined) return current;
      return setKey(key, updated);
    });
  keyQueues.set(key, next);
  next.finally(() => {
    if (keyQueues.get(key) === next) {
      keyQueues.delete(key);
    }
  });
  return next;
}

export function subscribe(keysArray, callback) {
  const keySet = new Set(Array.isArray(keysArray) ? keysArray : []);
  const handler = (changes, areaName) => {
    if (areaName !== 'local') return;
    const changedKeys = Object.keys(changes).filter((k) => keySet.size === 0 || keySet.has(k));
    if (changedKeys.length === 0) return;
    const filtered = {};
    for (const k of changedKeys) {
      filtered[k] = changes[k];
    }
    callback(filtered, changedKeys);
  };

  if (isDesktopContext()) {
    return window.desktopApi.onStorageChanged((changes) => handler(changes || {}, 'local'));
  }

  if (isExtensionContext() && chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }

  localListeners.add(handler);
  const windowStorageHandler = (ev) => {
    if (!ev.key || !ev.key.startsWith(LOCAL_PREFIX)) return;
    const logicalKey = ev.key.slice(LOCAL_PREFIX.length);
    if (keySet.size > 0 && !keySet.has(logicalKey)) return;
    let newValue;
    let oldValue;
    try { newValue = ev.newValue ? JSON.parse(ev.newValue) : undefined; } catch { /* ignore */ }
    try { oldValue = ev.oldValue ? JSON.parse(ev.oldValue) : undefined; } catch { /* ignore */ }
    callback({ [logicalKey]: { oldValue, newValue } }, [logicalKey]);
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', windowStorageHandler);
  }
  return () => {
    localListeners.delete(handler);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', windowStorageHandler);
    }
  };
}

export async function sendRuntimeMessage(msg) {
  if (isDesktopContext()) {
    try {
      return await window.desktopApi.sendMessage(msg);
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  }
  if (!isExtensionContext() || typeof chrome?.runtime?.sendMessage !== 'function') {
    return { ok: false, previewMode: true, error: 'Chế độ xem trước không có Background Service Worker.' };
  }
  try {
    const res = await chrome.runtime.sendMessage(msg);
    return res ?? { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export async function openOrFocusDashboard(hash = '#tasks') {
  const safeHash = typeof hash === 'string' && hash.startsWith('#') ? hash : `#${hash || 'tasks'}`;

  if (isDesktopContext()) {
    window.location.hash = safeHash;
    return { ok: true, desktopMode: true };
  }

  if (isExtensionContext() && typeof chrome?.runtime?.getURL === 'function' && chrome?.tabs) {
    const baseUrl = chrome.runtime.getURL('src/dashboard/dashboard.html');
    const targetUrl = `${baseUrl}${safeHash}`;

    try {
      if (typeof chrome.runtime.getContexts === 'function') {
        const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
        const existing = contexts.find(
          (c) => typeof c.documentUrl === 'string' && c.documentUrl.startsWith(baseUrl) && typeof c.tabId === 'number' && c.tabId >= 0
        );
        if (existing) {
          await chrome.tabs.update(existing.tabId, { active: true, url: targetUrl });
          if (chrome.windows && typeof existing.windowId === 'number' && existing.windowId >= 0) {
            try {
              await chrome.windows.update(existing.windowId, { focused: true });
            } catch {
              // ignore window focus errors
            }
          }
          return { ok: true, reused: true };
        }
      }
    } catch {
      // Fallback to creating a new tab below
    }

    await chrome.tabs.create({ url: targetUrl });
    return { ok: true, reused: false };
  }

  // Browser preview fallback
  if (typeof window !== 'undefined') {
    const search = window.location?.search || '';
    const url = `../dashboard/dashboard.html${search}${safeHash}`;
    window.open(url, '_blank', 'noopener');
    return { ok: true, previewMode: true };
  }
  return { ok: false };
}
