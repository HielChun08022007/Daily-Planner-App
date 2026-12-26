import { ALARM_PREFIX, CATCHUP_WINDOW_MIN, STORAGE_KEYS } from '../shared/constants.js';
import {
  formatCountdown,
  formatViDateTime,
  isInQuietHours,
  parseLocalDateTime,
  toDateStr,
} from '../shared/date-utils.js';
import { getKey, openOrFocusDashboard, updateKey } from '../shared/storage.js';

const MINUTE_MS = 60_000;
const SCHEDULE_SNOOZE_MIN = 5;
const TEST_NOTIFICATION_PREFIX = 'test:';

/**
 * Parses `task:<id>:<ts>`, `sched:<id>:<YYYY-MM-DD>` and `snooze:<entityType>:<id>:<ts>`.
 * The suffix is taken from the last colon so ids containing colons stay intact.
 */
export function parseAlarmName(name) {
  if (typeof name !== 'string') return null;
  let entityType;
  let rest;
  const isSnooze = name.startsWith(ALARM_PREFIX.SNOOZE);
  if (isSnooze) {
    rest = name.slice(ALARM_PREFIX.SNOOZE.length);
    const typeEnd = rest.indexOf(':');
    entityType = rest.slice(0, typeEnd);
    if (entityType !== 'task' && entityType !== 'schedule') return null;
    rest = rest.slice(typeEnd + 1);
  } else if (name.startsWith(ALARM_PREFIX.TASK)) {
    entityType = 'task';
    rest = name.slice(ALARM_PREFIX.TASK.length);
  } else if (name.startsWith(ALARM_PREFIX.SCHED)) {
    entityType = 'schedule';
    rest = name.slice(ALARM_PREFIX.SCHED.length);
  } else {
    return null;
  }
  const suffixAt = rest.lastIndexOf(':');
  if (suffixAt <= 0) return null;
  return { entityType, entityId: rest.slice(0, suffixAt), suffix: rest.slice(suffixAt + 1), isSnooze };
}

function joinParts(parts) {
  return parts.filter(Boolean).join(' • ');
}

function describeDeadline(task, nowMs) {
  const due = parseLocalDateTime(task.dueAt);
  if (!due) return '';
  const diffMs = due.getTime() - nowMs;
  let relative = 'đến hạn ngay bây giờ';
  if (diffMs >= MINUTE_MS) relative = `còn ${formatCountdown(diffMs)}`;
  else if (diffMs <= -MINUTE_MS) relative = `đã quá hạn ${formatCountdown(diffMs)}`;
  return `Hạn ${formatViDateTime(task.dueAt)} (${relative})`;
}

async function buildTaskContent({ entityId, suffix, isSnooze }, nowMs) {
  const tasks = await getKey(STORAGE_KEYS.TASKS);
  const task = tasks.find((t) => t.id === entityId);
  if (!task) return null;

  // A snooze is only valid while it is still the task's current one
  // (completing, re-snoozing or rescheduling the task supersedes it).
  if (isSnooze && task.snoozedUntil !== Number(suffix)) return null;

  if (task.kind === 'daily_habit') {
    const triggerMs = Number(suffix);
    const occurrenceDate = isSnooze
      ? toDateStr(new Date(nowMs))
      : toDateStr(new Date(triggerMs + task.remindBeforeMin * MINUTE_MS));
    if (task.lastCompletedDate && task.lastCompletedDate >= occurrenceDate) return null;
    // An alarm delivered late (after sleep) for a previous day is no longer useful
    const isLate = nowMs - triggerMs > CATCHUP_WINDOW_MIN * MINUTE_MS;
    if (isLate && occurrenceDate < toDateStr(new Date(nowMs))) return null;
  } else if (task.status === 'done') {
    return null;
  }

  const timing = task.kind === 'daily_habit'
    ? `Nhắc hàng ngày lúc ${task.dailyTime || '--:--'}`
    : describeDeadline(task, nowMs);
  return {
    title: `Nhắc việc: ${task.title}`,
    message: joinParts([timing, task.subject, task.note]) || 'Đến giờ thực hiện công việc này.',
  };
}

async function buildScheduleContent({ entityId, suffix, isSnooze }, nowMs) {
  const schedule = await getKey(STORAGE_KEYS.SCHEDULE);
  const item = schedule.items.find((s) => s.id === entityId);
  if (!item || !item.active) return null;
  if (!isSnooze) {
    const end = parseLocalDateTime(`${suffix}T${item.endTime}`);
    if (end && nowMs >= end.getTime()) return null;
  }
  return {
    title: `Lịch học: ${item.subject}`,
    message: joinParts([
      `${item.startTime} - ${item.endTime}`,
      item.room && `Phòng ${item.room}`,
      item.note,
    ]),
  };
}

export async function fireNotificationForAlarm(alarmName, nowMs = Date.now()) {
  const parsed = parseAlarmName(alarmName);
  if (!parsed) return { shown: false, reason: 'unknown_alarm' };

  const content = parsed.entityType === 'schedule'
    ? await buildScheduleContent(parsed, nowMs)
    : await buildTaskContent(parsed, nowMs);
  if (!content) return { shown: false, reason: 'not_applicable' };

  return showEntityNotification({
    entityType: parsed.entityType,
    entityId: parsed.entityId,
    title: content.title,
    message: content.message,
    occurrenceKey: alarmName,
    isSnooze: parsed.isSnooze,
    nowMs,
  });
}

function buildOptions({ title, message, settings, buttons }) {
  const options = {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('assets/icons/icon128.png'),
    title,
    message,
    priority: 2,
    requireInteraction: true,
    silent: Boolean(settings.silentNotifications),
  };
  if (buttons) options.buttons = buttons;
  return options;
}

export async function showEntityNotification({
  entityType,
  entityId,
  title,
  message,
  occurrenceKey,
  isSnooze = false,
  nowMs = Date.now(),
}) {
  const settings = await getKey(STORAGE_KEYS.SETTINGS);
  // Not recorded as fired, so catch-up may still deliver it if quiet hours end shortly after
  if (!isSnooze && isInQuietHours(new Date(nowMs), settings.quietHours)) {
    return { shown: false, reason: 'quiet_hours' };
  }

  // The occurrence key doubles as notification id: re-creating it replaces the toast.
  const notificationId = occurrenceKey;

  // Check-and-claim inside one serialized update so an alarm and a catch-up cannot both show it
  let claimed = false;
  await updateKey(STORAGE_KEYS.META, (meta) => {
    if (!isSnooze && Object.hasOwn(meta.firedKeys, occurrenceKey)) return undefined;
    claimed = true;
    meta.firedKeys[occurrenceKey] = nowMs;
    meta.activeNotifications[notificationId] = { entityType, entityId, occurrenceKey };
    return meta;
  });
  if (!claimed) return { shown: false, reason: 'already_fired' };

  const buttons = entityType === 'schedule'
    ? [{ title: 'Đã rõ' }, { title: `Báo lại ${SCHEDULE_SNOOZE_MIN} phút` }]
    : [{ title: 'Hoàn thành' }, { title: `Báo lại ${settings.defaultSnoozeMin} phút` }];

  try {
    await chrome.notifications.create(notificationId, buildOptions({ title, message, settings, buttons }));
  } catch (err) {
    // Release the claim so the next reconcile can retry
    await updateKey(STORAGE_KEYS.META, (meta) => {
      delete meta.firedKeys[occurrenceKey];
      delete meta.activeNotifications[notificationId];
      return meta;
    });
    throw err;
  }
  return { shown: true, notificationId };
}

export async function showTestNotification() {
  const settings = await getKey(STORAGE_KEYS.SETTINGS);
  const notificationId = `${TEST_NOTIFICATION_PREFIX}${Date.now()}`;
  await chrome.notifications.create(notificationId, buildOptions({
    title: 'Thông báo thử nghiệm',
    message: 'Thông báo đang hoạt động. Bạn sẽ nhận được nhắc việc và lịch học tại đây.',
    settings,
  }));
  return { shown: true, notificationId };
}

function forgetNotification(notificationId) {
  return updateKey(STORAGE_KEYS.META, (meta) => {
    if (!Object.hasOwn(meta.activeNotifications, notificationId)) return undefined;
    delete meta.activeNotifications[notificationId];
    return meta;
  });
}

async function dismissNotification(notificationId) {
  await chrome.notifications.clear(notificationId);
  await forgetNotification(notificationId);
}

async function resolveEntity(notificationId) {
  const meta = await getKey(STORAGE_KEYS.META);
  // onClosed may already have removed the entry; the id itself still identifies the entity
  return meta.activeNotifications[notificationId] || parseAlarmName(notificationId);
}

function patchTask(taskId, buildPatch) {
  return updateKey(STORAGE_KEYS.TASKS, (tasks) => {
    const index = tasks.findIndex((t) => t.id === taskId);
    if (index === -1) return undefined;
    tasks[index] = { ...tasks[index], ...buildPatch(tasks[index]), updatedAt: Date.now() };
    return tasks;
  });
}

async function snoozeEntity(entityType, entityId) {
  let snoozeMin = SCHEDULE_SNOOZE_MIN;
  if (entityType === 'task') {
    const settings = await getKey(STORAGE_KEYS.SETTINGS);
    snoozeMin = settings.defaultSnoozeMin;
  }
  const targetMs = Date.now() + snoozeMin * MINUTE_MS;
  if (entityType === 'task') {
    await patchTask(entityId, () => ({ snoozedUntil: targetMs }));
  }
  await chrome.alarms.create(`${ALARM_PREFIX.SNOOZE}${entityType}:${entityId}:${targetMs}`, { when: targetMs });
}

export async function handleNotificationButtonClick(notificationId, buttonIndex) {
  const entity = await resolveEntity(notificationId);
  if (entity) {
    const { entityType, entityId } = entity;
    if (buttonIndex === 0 && entityType === 'task') {
      await patchTask(entityId, (task) => (
        task.kind === 'daily_habit'
          ? { lastCompletedDate: toDateStr(new Date()), snoozedUntil: null }
          : { status: 'done', snoozedUntil: null }
      ));
    } else if (buttonIndex === 1) {
      await snoozeEntity(entityType, entityId);
    }
  }
  await dismissNotification(notificationId);
}

export async function handleNotificationClick(notificationId) {
  const entity = await resolveEntity(notificationId);
  await openOrFocusDashboard(entity?.entityType === 'schedule' ? '#schedule' : '#tasks');
  await dismissNotification(notificationId);
}

export async function handleNotificationClosed(notificationId) {
  await forgetNotification(notificationId);
}
