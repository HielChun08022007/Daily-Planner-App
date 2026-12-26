import { ALARM_PREFIX, ALL_STORAGE_KEYS, MSG_TYPES, STORAGE_KEYS } from '../shared/constants.js';
import { createDefaultData } from '../shared/schema.js';
import { setMany } from '../shared/storage.js';
import { reconcileAlarms } from './alarm-manager.js';
import {
  fireNotificationForAlarm,
  handleNotificationButtonClick,
  handleNotificationClick,
  handleNotificationClosed,
  showTestNotification,
} from './notification-handler.js';

// `_meta` is deliberately absent: reconcile writes to it, reacting would loop forever.
const RECONCILE_TRIGGER_KEYS = [STORAGE_KEYS.TASKS, STORAGE_KEYS.SCHEDULE, STORAGE_KEYS.SETTINGS];

function run(label, promise) {
  promise.catch((err) => console.error(`[service-worker] ${label}:`, err));
}

async function initializeMissingKeys() {
  // Raw read: storage.js fills defaults, which would hide which keys are actually missing
  const existing = await chrome.storage.local.get(ALL_STORAGE_KEYS);
  const missing = Object.entries(createDefaultData()).filter(([key]) => existing[key] === undefined);
  if (missing.length > 0) await setMany(Object.fromEntries(missing));
}

function respondWith(promise, sendResponse) {
  promise.then(
    () => sendResponse({ ok: true }),
    (err) => sendResponse({ ok: false, error: err?.message || String(err) })
  );
}

chrome.runtime.onInstalled.addListener(() => {
  run('onInstalled', initializeMissingKeys().then(() => reconcileAlarms()));
});

chrome.runtime.onStartup.addListener(() => {
  run('onStartup', reconcileAlarms({ triggerCatchup: true }));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  run('onAlarm', alarm.name === ALARM_PREFIX.RECONCILE ? reconcileAlarms() : fireNotificationForAlarm(alarm.name));
});

chrome.notifications.onButtonClicked.addListener((notificationId, buttonIndex) => {
  run('onButtonClicked', handleNotificationButtonClick(notificationId, buttonIndex));
});

chrome.notifications.onClicked.addListener((notificationId) => {
  run('onClicked', handleNotificationClick(notificationId));
});

chrome.notifications.onClosed.addListener((notificationId) => {
  run('onClosed', handleNotificationClosed(notificationId));
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (!RECONCILE_TRIGGER_KEYS.some((key) => key in changes)) return;
  run('onChanged', reconcileAlarms());
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === MSG_TYPES.TEST_NOTIFICATION) {
    respondWith(showTestNotification(), sendResponse);
    return true;
  }
  if (message?.type === MSG_TYPES.FORCE_RECONCILE) {
    respondWith(reconcileAlarms(), sendResponse);
    return true;
  }
  return false;
});
