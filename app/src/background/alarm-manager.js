import {
  ALARM_PREFIX,
  CATCHUP_WINDOW_MIN,
  FIRED_KEYS_RETENTION_DAYS,
  RECONCILE_INTERVAL_MIN,
  ROLLING_WINDOW_HOURS,
  STORAGE_KEYS,
} from '../shared/constants.js';
import { addDays, getIsoWeekday, parseLocalDateTime, toDateStr } from '../shared/date-utils.js';
import { getAll, updateKey } from '../shared/storage.js';
import { fireNotificationForAlarm } from './notification-handler.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const ALARM_TIME_TOLERANCE_MS = 1000;
const BADGE_COLOR = '#DC2626';

function triggerFor(dateTimeStr, remindBeforeMin) {
  const at = parseLocalDateTime(dateTimeStr);
  return at ? at.getTime() - (Number(remindBeforeMin) || 0) * MINUTE_MS : null;
}

/** All not-yet-completed reminder occurrences for the given days, regardless of trigger time. */
function listOccurrences(data, nowMs, dayOffsets) {
  const tasks = data?.[STORAGE_KEYS.TASKS] || [];
  const items = data?.[STORAGE_KEYS.SCHEDULE]?.items || [];
  const todayStr = toDateStr(new Date(nowMs));
  const days = dayOffsets.map((offset) => {
    const dateStr = addDays(todayStr, offset);
    return { dateStr, isoDay: getIsoWeekday(dateStr) };
  });
  const events = [];
  const add = (name, when, entityType, entityId, isSnooze = false) => {
    if (when !== null) events.push({ name, when, entityType, entityId, isSnooze });
  };

  for (const task of tasks) {
    const isHabit = task.kind === 'daily_habit';
    if (isHabit) {
      for (const { dateStr, isoDay } of days) {
        if (task.repeat === 'weekdays' && isoDay > 5) continue;
        if (task.lastCompletedDate && task.lastCompletedDate >= dateStr) continue;
        const when = triggerFor(`${dateStr}T${task.dailyTime}`, task.remindBeforeMin);
        add(`${ALARM_PREFIX.TASK}${task.id}:${when}`, when, 'task', task.id);
      }
    } else if (task.status !== 'done') {
      const when = triggerFor(task.dueAt, task.remindBeforeMin);
      add(`${ALARM_PREFIX.TASK}${task.id}:${when}`, when, 'task', task.id);
    }

    const isDone = isHabit ? task.lastCompletedDate === todayStr : task.status === 'done';
    if (task.snoozedUntil && !isDone) {
      add(`${ALARM_PREFIX.SNOOZE}task:${task.id}:${task.snoozedUntil}`, task.snoozedUntil, 'task', task.id, true);
    }
  }

  for (const item of items) {
    if (item.active === false) continue;
    for (const { dateStr, isoDay } of days) {
      if (item.dayOfWeek !== isoDay) continue;
      const when = triggerFor(`${dateStr}T${item.startTime}`, item.remindBeforeMin);
      add(`${ALARM_PREFIX.SCHED}${item.id}:${dateStr}`, when, 'schedule', item.id);
    }
  }
  return events;
}

/** @returns {Array<{name: string, when?: number, periodInMinutes?: number}>} */
export function computeDesiredAlarms(data, nowMs = Date.now()) {
  const windowEnd = nowMs + ROLLING_WINDOW_HOURS * HOUR_MS;
  const upcoming = listOccurrences(data, nowMs, [0, 1])
    .filter((ev) => ev.when > nowMs && (ev.isSnooze || ev.when <= windowEnd))
    .map(({ name, when }) => ({ name, when }));
  return [{ name: ALARM_PREFIX.RECONCILE, periodInMinutes: RECONCILE_INTERVAL_MIN }, ...upcoming];
}

/** @returns {Array<{name: string, when: number, entityType: string, entityId: string, isSnooze: boolean}>} */
export function findCatchupEvents(data, nowMs = Date.now()) {
  const firedKeys = data?.[STORAGE_KEYS.META]?.firedKeys || {};
  // Yesterday is included for reminders missed just before midnight
  return listOccurrences(data, nowMs, [-1, 0, 1]).filter(
    (ev) => ev.when <= nowMs
      && nowMs - ev.when <= CATCHUP_WINDOW_MIN * MINUTE_MS
      && !Object.hasOwn(firedKeys, ev.name)
  );
}

export function countOverdueTasks(tasks, nowMs = Date.now()) {
  return (tasks || []).filter((task) => {
    if (task.kind !== 'deadline' || task.status === 'done') return false;
    const due = parseLocalDateTime(task.dueAt);
    return due !== null && due.getTime() < nowMs;
  }).length;
}

export function pruneFiredKeys(firedKeys, nowMs = Date.now()) {
  const cutoff = nowMs - FIRED_KEYS_RETENTION_DAYS * DAY_MS;
  return Object.fromEntries(Object.entries(firedKeys || {}).filter(([, firedAt]) => firedAt >= cutoff));
}

function pruneMeta(nowMs) {
  return updateKey(STORAGE_KEYS.META, (meta) => {
    const firedKeys = pruneFiredKeys(meta.firedKeys, nowMs);
    // Entries whose toast vanished without onClosed (e.g. browser quit) expire with their fired key
    const activeNotifications = Object.fromEntries(
      Object.entries(meta.activeNotifications).filter(([, entry]) => Object.hasOwn(firedKeys, entry.occurrenceKey))
    );
    const unchanged = Object.keys(firedKeys).length === Object.keys(meta.firedKeys).length
      && Object.keys(activeNotifications).length === Object.keys(meta.activeNotifications).length;
    return unchanged ? undefined : { ...meta, firedKeys, activeNotifications };
  });
}

async function updateBadge(tasks, nowMs) {
  const count = countOverdueTasks(tasks, nowMs);
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
  await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
}

function isSameAlarm(existing, desired) {
  if (desired.periodInMinutes) return existing.periodInMinutes === desired.periodInMinutes;
  return Math.abs(existing.scheduledTime - desired.when) <= ALARM_TIME_TOLERANCE_MS;
}

async function syncAlarms(desiredAlarms, nowMs) {
  const desiredByName = new Map(desiredAlarms.map((alarm) => [alarm.name, alarm]));
  const kept = new Set();

  for (const alarm of await chrome.alarms.getAll()) {
    const desired = desiredByName.get(alarm.name);
    if (desired && isSameAlarm(alarm, desired)) {
      kept.add(alarm.name);
      continue;
    }
    // Schedule snoozes exist only as alarms, so future snoozes are never treated as stale.
    // Superseded task snoozes are rejected when they fire.
    if (alarm.name.startsWith(ALARM_PREFIX.SNOOZE) && alarm.scheduledTime > nowMs) continue;
    await chrome.alarms.clear(alarm.name);
  }

  for (const { name, when, periodInMinutes } of desiredAlarms) {
    if (kept.has(name)) continue;
    await chrome.alarms.create(
      name,
      periodInMinutes ? { delayInMinutes: periodInMinutes, periodInMinutes } : { when }
    );
  }
}

async function runReconcile({ triggerCatchup }) {
  const nowMs = Date.now();
  const meta = await pruneMeta(nowMs);
  const data = { ...(await getAll()), [STORAGE_KEYS.META]: meta };

  await updateBadge(data[STORAGE_KEYS.TASKS], nowMs);
  await syncAlarms(computeDesiredAlarms(data, nowMs), nowMs);

  if (!triggerCatchup) return;
  for (const event of findCatchupEvents(data, nowMs)) {
    try {
      await fireNotificationForAlarm(event.name, nowMs);
    } catch (err) {
      console.error('[alarm-manager] catch-up failed:', event.name, err);
    }
  }
}

let reconcileChain = Promise.resolve();

/** Runs are serialized: concurrent triggers queue up instead of racing on chrome.alarms. */
export function reconcileAlarms({ triggerCatchup = true } = {}) {
  const run = reconcileChain.then(() => runReconcile({ triggerCatchup }));
  reconcileChain = run.catch(() => {});
  return run;
}
