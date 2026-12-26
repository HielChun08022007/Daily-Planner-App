'use strict';

// Pure Node module: must never import `electron` so it can be unit-tested directly.

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const CHECK_INTERVAL_MS = 15_000;
const CATCHUP_WINDOW_MIN = 15;
const FIRED_KEYS_RETENTION_DAYS = 7;
const FALLBACK_SNOOZE_MIN = 10;

// `_meta` is deliberately absent: checks write to it, reacting would loop forever.
const TRIGGER_KEYS = ['tasks', 'schedule', 'settings'];

// Yesterday covers reminders missed just before midnight; tomorrow covers events just after
// midnight whose "remind before" moment falls on today.
const DAY_OFFSETS = [-1, 0, 1];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toDateStr(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseLocalDateTime(isoMinute) {
  if (typeof isoMinute !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(isoMinute.trim());
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  if (hour > 23 || minute > 59) return null;
  const d = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
}

/** ISO weekday: 1 = Monday ... 7 = Sunday. Accepts a Date or a local `YYYY-MM-DD` string. */
function getIsoWeekday(date = new Date()) {
  const d = date instanceof Date ? date : parseLocalDateTime(`${date}T00:00`) || new Date(date);
  return d.getDay() || 7;
}

function isValidDateStr(dateStr) {
  return typeof dateStr === 'string' && parseLocalDateTime(`${dateStr.trim()}T00:00`) !== null;
}

function getWeekStartStr(dateStr) {
  const d = parseLocalDateTime(`${dateStr.trim()}T00:00`);
  d.setDate(d.getDate() - (getIsoWeekday(d) - 1));
  return toDateStr(d);
}

// ---- Mirrors app/src/modules/schedule/schedule.service.js: keep both in step ----

/** Whole days since the epoch, free of time zone and DST effects. */
function toUtcDay(dateStr) {
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

/** 1 for the first week, below 1 before the semester; null when no semester start is set. */
function getSemesterWeekNumber(semester, dateOrStr = new Date()) {
  if (!semester?.week1Monday || !isValidDateStr(semester.week1Monday)) return null;
  const dateStr = typeof dateOrStr === 'string' ? dateOrStr : toDateStr(dateOrStr);
  if (!isValidDateStr(dateStr)) return null;
  const diffDays = toUtcDay(dateStr) - toUtcDay(getWeekStartStr(semester.week1Monday));
  return Math.floor(diffDays / 7) + 1;
}

function findHolidayForDate(semester, dateStr) {
  const holidays = Array.isArray(semester?.holidays) ? semester.holidays : [];
  return holidays.find((h) => h.startDate <= dateStr && dateStr <= (h.endDate || h.startDate)) || null;
}

function isDateHoliday(semester, dateStr) {
  return findHolidayForDate(semester, dateStr) !== null;
}

/** Whether the class takes place on that date. Unrelated to `item.active`, which only mutes reminders. */
function isScheduleItemActiveOnDate(item, semester, dateStr, { ignoreSkipped = false } = {}) {
  if (getIsoWeekday(dateStr) !== item.dayOfWeek) return false;
  if (!ignoreSkipped && item.skippedDates?.includes(dateStr)) return false;
  if (isDateHoliday(semester, dateStr)) return false;
  const week = getSemesterWeekNumber(semester, dateStr);
  if (week === null) return true;
  if (Array.isArray(item.weeks) && item.weeks.length > 0) return item.weeks.includes(week);
  return week >= 1 && week <= (semester.totalWeeks || 22);
}

// ---- End of mirrored code ----

function parseTimeToMinutes(timeStr) {
  const match = typeof timeStr === 'string' ? /^(\d{2}):(\d{2})$/.exec(timeStr.trim()) : null;
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  return h > 23 || m > 59 ? null : h * 60 + m;
}

function isInQuietHours(date, quietHours) {
  if (!quietHours || !quietHours.enabled) return false;
  const startMin = parseTimeToMinutes(quietHours.start);
  const endMin = parseTimeToMinutes(quietHours.end);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const d = date instanceof Date ? date : new Date(date);
  const curMin = d.getHours() * 60 + d.getMinutes();
  if (startMin < endMin) return curMin >= startMin && curMin < endMin;
  // Overnight wrap-around (e.g. 23:00 -> 06:30)
  return curMin >= startMin || curMin < endMin;
}

function adjustTriggerForQuietHours(triggerMs, eventMs, quietHours, nowMs = Date.now()) {
  const trigger = new Date(triggerMs);
  if (!quietHours || !quietHours.enabled || !isInQuietHours(trigger, quietHours)) return triggerMs;

  const startMin = parseTimeToMinutes(quietHours.start);
  const endMin = parseTimeToMinutes(quietHours.end);
  const curMin = trigger.getHours() * 60 + trigger.getMinutes();
  const isOvernight = startMin > endMin;
  const startDayOffset = isOvernight && curMin < endMin ? -1 : 0;
  const endDayOffset = isOvernight && curMin >= startMin ? 1 : 0;
  const atMinute = (dayOffset, minutes) => new Date(
    trigger.getFullYear(), trigger.getMonth(), trigger.getDate() + dayOffset, 0, minutes, 0, 0
  ).getTime();
  const qStartMs = atMinute(startDayOffset, startMin);
  const qEndMs = atMinute(endDayOffset, endMin);

  if (eventMs !== null && eventMs !== undefined && eventMs <= qEndMs) {
    const earlyMs = qStartMs - MINUTE_MS;
    return earlyMs >= nowMs - CATCHUP_WINDOW_MIN * MINUTE_MS ? earlyMs : qEndMs;
  }
  return qEndMs;
}

/**
 * When the lead time has passed unreported, an upcoming event is reminded right away; otherwise the
 * reminder falls back to the event itself. A lead time already over at `knownSinceMs` was never missed,
 * so entering such a deadline does not remind at once.
 */
function resolveTrigger(eventMs, remindBeforeMin, { quietHours, nowMs, knownSinceMs }) {
  const rawTriggerMs = eventMs - (Number(remindBeforeMin) || 0) * MINUTE_MS;
  const leadMissed = rawTriggerMs < eventMs && rawTriggerMs < nowMs - CATCHUP_WINDOW_MIN * MINUTE_MS;
  let baseMs = rawTriggerMs;
  // Must also hold once the event has passed, or the due-time reminder is lost at `eventMs`
  if (leadMissed) {
    baseMs = eventMs > nowMs && rawTriggerMs >= knownSinceMs ? nowMs : eventMs;
  }
  return { rawTriggerMs, when: adjustTriggerForQuietHours(baseMs, eventMs, quietHours, nowMs) };
}

/** Entries saved by older versions have only `remindBeforeMin`. */
function hasRemindOffsets(entity) {
  return entity.remindOffsets?.length > 0;
}

/** Minutes before the event. */
function getRemindOffsets(entity) {
  return hasRemindOffsets(entity) ? entity.remindOffsets : [Number(entity.remindBeforeMin) || 0];
}

/**
 * The one reminder that counts at `nowMs`: of those already due only the closest to the event, so a
 * computer turned on late is not flooded; otherwise the next one.
 */
function resolveReminder(eventMs, entity, context) {
  const offsets = getRemindOffsets(entity);
  if (!hasRemindOffsets(entity)) return { offset: offsets[0], ...resolveTrigger(eventMs, offsets[0], context) };
  // Those already over when the entry was saved are skipped, or saving it would remind at once
  const ahead = offsets.filter((offset) => eventMs - offset * MINUTE_MS >= context.knownSinceMs - MINUTE_MS);
  if (ahead.length === 0) {
    // Falls back to the event itself, unless the last reminder was already shown (e.g. then snoozed)
    const offset = Math.min(...offsets);
    return { offset, ...resolveTrigger(eventMs, 0, context), rawTriggerMs: eventMs - offset * MINUTE_MS };
  }
  const reminders = ahead
    .sort((a, b) => a - b)
    .map((offset) => ({ offset, ...resolveTrigger(eventMs, offset, context) }));
  return reminders.find((r) => r.when <= context.nowMs)
    || reminders.reduce((next, r) => (r.when < next.when ? r : next));
}

/** When the entry got its current form; 0 when unknown (e.g. classes saved by older versions). */
function getKnownSinceMs(entity) {
  return Math.max(Number(entity.createdAt) || 0, Number(entity.updatedAt) || 0);
}

/** An event already over when its entry was created or edited cannot have been missed. */
function wasOverWhenEntered(eventMs, knownSinceMs) {
  return eventMs < knownSinceMs - MINUTE_MS;
}

function pruneFiredKeys(firedKeys, nowMs = Date.now()) {
  const cutoff = nowMs - FIRED_KEYS_RETENTION_DAYS * DAY_MS;
  return Object.fromEntries(Object.entries(firedKeys || {}).filter(([, firedAt]) => firedAt >= cutoff));
}

function countOverdueTasks(tasks, nowMs = Date.now()) {
  return (tasks || []).filter((task) => {
    if (task.kind !== 'deadline' || task.status === 'done') return false;
    const due = parseLocalDateTime(task.dueAt);
    return due !== null && due.getTime() < nowMs;
  }).length;
}

/** Same definition as the dashboard sidebar: habits not done today + unfinished deadlines. */
function countPendingTasks(tasks, nowMs) {
  const now = new Date(nowMs);
  const todayStr = toDateStr(now);
  const isWeekend = getIsoWeekday(now) > 5;
  return (tasks || []).filter((task) => {
    if (task.kind !== 'daily_habit') return task.status !== 'done';
    return task.lastCompletedDate !== todayStr && !(task.repeat === 'weekdays' && isWeekend);
  }).length;
}

function formatCountdown(diffMs) {
  const totalMin = Math.round(Math.abs(diffMs) / MINUTE_MS);
  if (totalMin < 60) return `${totalMin} phút`;
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return h > 0 ? `${d} ngày ${h} giờ` : `${d} ngày`;
  return m > 0 ? `${h} giờ ${m} phút` : `${h} giờ`;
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
  const when = `${pad2(due.getDate())}/${pad2(due.getMonth() + 1)} ${pad2(due.getHours())}:${pad2(due.getMinutes())}`;
  return `Hạn ${when} (${relative})`;
}

function buildTaskContent(task, nowMs) {
  const timing = task.kind === 'daily_habit'
    ? `Nhắc hàng ngày lúc ${task.dailyTime || '--:--'}`
    : describeDeadline(task, nowMs);
  return {
    title: `Nhắc việc: ${task.title}`,
    message: joinParts([timing, task.subject, task.note]) || 'Đến giờ thực hiện công việc này.',
  };
}

const WEEKDAY_LABELS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];

const SCHEDULE_TITLE_PREFIXES = Object.freeze({
  class: { upcoming: 'Sắp vào học', started: 'Đang trong giờ học' },
  exam: { upcoming: 'Lịch thi', started: 'Đang thi' },
  makeup: { upcoming: 'Học bù', started: 'Đang học bù' },
  other: { upcoming: 'Nhắc lịch', started: 'Đang diễn ra' },
});

/** `entity` is a weekly class (no `kind`) or a dated event (exam, make-up class, other). */
function buildScheduleContent(entity, { startMs, nowMs } = {}) {
  const { subject, courseCode, room, campus } = entity;
  const started = Number.isFinite(startMs) && Number.isFinite(nowMs) && nowMs >= startMs;
  const prefixes = SCHEDULE_TITLE_PREFIXES[entity.kind || 'class'] || SCHEDULE_TITLE_PREFIXES.other;
  const prefix = started ? prefixes.started : prefixes.upcoming;
  const typeTag = entity.classType === 'BT/TN' ? '[BT/TN] ' : '';
  const name = courseCode && !subject.includes(courseCode) ? `${courseCode} - ${subject}` : subject;
  const place = room
    ? `Phòng ${room}${campus ? ` (CS${campus})` : ''}`
    : campus && `Cơ sở ${campus}`;
  // Reminders can come days ahead, when the time alone would read as today
  const start = Number.isFinite(startMs) ? new Date(startMs) : null;
  const day = start && toDateStr(start) !== toDateStr(nowMs)
    ? `${WEEKDAY_LABELS[start.getDay()]} ${pad2(start.getDate())}/${pad2(start.getMonth() + 1)}, `
    : '';
  return {
    title: `${prefix}: ${typeTag}${name}`,
    message: joinParts([`${day}${entity.startTime}–${entity.endTime}`, place, entity.note]),
  };
}

function triggerFor(dateTimeStr, remindBeforeMin) {
  const at = parseLocalDateTime(dateTimeStr);
  return at ? at.getTime() - (Number(remindBeforeMin) || 0) * MINUTE_MS : null;
}

function hasClassEnded(item, dateStr, nowMs) {
  const start = parseLocalDateTime(`${dateStr}T${item.startTime}`);
  const end = parseLocalDateTime(`${dateStr}T${item.endTime}`);
  // An end at or before the start is not a usable end time (e.g. a class crossing midnight)
  if (!start || !end || end <= start) return false;
  return nowMs >= end.getTime();
}

/**
 * Reminders due at `nowMs` (within the catch-up window) that have not fired yet.
 * A snooze has its own occurrence key, so it fires although the original reminder already did,
 * but still only once.
 * @returns {Array<{occurrenceKey: string, triggerMs: number, entityType: 'task'|'schedule',
 *   entityId: string, isSnooze: boolean, title: string, message: string}>}
 */
function listOccurrences(data, nowMs, dayOffsets) {
  const tasks = data?.tasks || [];
  const items = data?.schedule?.items || [];
  const quietHours = data?.settings?.quietHours;
  const now = new Date(nowMs);
  const todayStr = toDateStr(now);
  const days = dayOffsets.map((offset) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    return { dateStr: toDateStr(day), isoDay: getIsoWeekday(day) };
  });

  const events = [];
  const pushEvent = (occurrenceKey, rawTriggerMs, when, entityType, entity, isSnooze = false, extra = {}) => {
    if (when === null) return;
    const content = entityType === 'schedule'
      ? buildScheduleContent(entity, { startMs: extra.startMs, nowMs })
      : buildTaskContent(entity, nowMs);
    events.push({
      occurrenceKey,
      rawTriggerMs,
      triggerMs: when,
      entityType,
      entityId: entity.id,
      entityTitle: entityType === 'schedule' ? entity.subject : entity.title,
      kind: entityType === 'schedule' ? 'schedule' : entity.kind,
      isSnooze,
      ...extra,
      ...content,
    });
  };

  for (const task of tasks) {
    const isHabit = task.kind === 'daily_habit';
    const knownSinceMs = getKnownSinceMs(task);
    if (isHabit) {
      for (const { dateStr, isoDay } of days) {
        if (task.repeat === 'weekdays' && isoDay > 5) continue;
        if (task.lastCompletedDate && task.lastCompletedDate >= dateStr) continue;
        const eventMs = parseLocalDateTime(`${dateStr}T${task.dailyTime}`)?.getTime() ?? null;
        if (eventMs === null || wasOverWhenEntered(eventMs, knownSinceMs)) continue;
        const { rawTriggerMs, when } = resolveTrigger(eventMs, task.remindBeforeMin, { quietHours, nowMs, knownSinceMs });
        pushEvent(`task:${task.id}:${rawTriggerMs}`, rawTriggerMs, when, 'task', task);
      }
    } else if (task.status !== 'done') {
      const eventMs = parseLocalDateTime(task.dueAt)?.getTime() ?? null;
      if (eventMs !== null && !wasOverWhenEntered(eventMs, knownSinceMs)) {
        const { rawTriggerMs, when } = resolveReminder(eventMs, task, { quietHours, nowMs, knownSinceMs });
        pushEvent(`task:${task.id}:${rawTriggerMs}`, rawTriggerMs, when, 'task', task);
      }
    }

    const isDone = isHabit
      ? Boolean(task.lastCompletedDate) && task.lastCompletedDate >= todayStr
      : task.status === 'done';
    if (task.snoozedUntil && !isDone) {
      pushEvent(`snooze:task:${task.id}:${task.snoozedUntil}`, task.snoozedUntil, task.snoozedUntil, 'task', task, true);
    }
  }

  const pushScheduleEntry = (occurrenceKey, entity, dateStr) => {
    const knownSinceMs = getKnownSinceMs(entity);
    const start = parseLocalDateTime(`${dateStr}T${entity.startTime}`);
    const end = parseLocalDateTime(`${dateStr}T${entity.endTime}`);
    if (!start) return;
    const startMs = start.getTime();
    const endMs = end && end > start ? end.getTime() : null;
    if (endMs !== null && nowMs >= endMs) return;
    if (wasOverWhenEntered(startMs, knownSinceMs)) return;
    const { offset, rawTriggerMs, when } = resolveReminder(startMs, entity, { quietHours, nowMs, knownSinceMs });
    // Older entries have the key without the offset; once reminded, saving them again must not repeat it,
    // also when quiet hours moved that reminder ahead of `rawTriggerMs`
    const firedAt = data?._meta?.firedKeys?.[occurrenceKey];
    const isCovered = rawTriggerMs <= firedAt
      || adjustTriggerForQuietHours(rawTriggerMs, startMs, quietHours, firedAt) <= firedAt;
    const key = hasRemindOffsets(entity) && !isCovered ? `${occurrenceKey}:${offset}` : occurrenceKey;
    pushEvent(key, rawTriggerMs, when, 'schedule', entity, false, { startMs, endMs });
  };

  for (const item of items) {
    if (item.active === false) continue;
    for (const { dateStr } of days) {
      if (!isScheduleItemActiveOnDate(item, data?.schedule?.semester, dateStr)) continue;
      pushScheduleEntry(`sched:${item.id}:${dateStr}`, item, dateStr);
    }
  }

  const hasReminderStarted = (ev) => {
    const startMs = parseLocalDateTime(`${ev.date}T${ev.startTime}`)?.getTime();
    return startMs > nowMs && startMs - Math.max(...getRemindOffsets(ev)) * MINUTE_MS <= nowMs;
  };
  for (const ev of data?.schedule?.events || []) {
    if (ev.active === false || !(days.some((d) => d.dateStr === ev.date) || hasReminderStarted(ev))) continue;
    // With the start time, so an event moved to another hour of the same day is reminded again
    pushScheduleEntry(`sched-ev:${ev.id}:${ev.date}:${ev.startTime}`, ev, ev.date);
  }
  return events;
}

function computeDueEvents(data, nowMs = Date.now()) {
  const firedKeys = data?._meta?.firedKeys || {};
  return listOccurrences(data, nowMs, DAY_OFFSETS).filter((ev) => (
    ev.triggerMs <= nowMs
    && nowMs - ev.triggerMs <= CATCHUP_WINDOW_MIN * MINUTE_MS
    && !Object.hasOwn(firedKeys, ev.occurrenceKey)
  ));
}

function findMissedSummaryEvents(data, nowMs = Date.now()) {
  const firedKeys = data?._meta?.firedKeys || {};
  return listOccurrences(data, nowMs, [0]).filter((ev) => {
    if (nowMs - ev.triggerMs <= CATCHUP_WINDOW_MIN * MINUTE_MS) return false;
    if (Object.hasOwn(firedKeys, ev.occurrenceKey)) return false;
    if (ev.kind === 'schedule') return ev.startMs <= nowMs && ev.endMs !== null && nowMs < ev.endMs;
    return true;
  });
}

function createScheduler({ store, notify, onReminderFired, onBadgeUpdate }) {
  let timer = null;
  let unsubscribe = null;
  let checkChain = Promise.resolve();

  function getSettings() {
    return store.get(['settings']).settings || {};
  }

  function pruneMeta(nowMs) {
    return store.updateKey('_meta', (meta) => {
      const current = meta.firedKeys || {};
      const currentCount = Object.keys(current).length;
      const firedKeys = pruneFiredKeys(current, nowMs);
      if (Object.keys(firedKeys).length === currentCount) return undefined;
      // Unfinished deadlines and snoozes never expire: without their key they would be reported again
      for (const { occurrenceKey } of listOccurrences(store.get(), nowMs, DAY_OFFSETS)) {
        if (Object.hasOwn(current, occurrenceKey)) firedKeys[occurrenceKey] = current[occurrenceKey];
      }
      return Object.keys(firedKeys).length === currentCount ? undefined : { ...meta, firedKeys };
    });
  }

  async function fireEvent(event, settings, nowMs) {
    const { entityType, entityId, title, message, occurrenceKey, isSnooze } = event;
    // Claimed on disk before showing, so a crash or restart can never show it twice
    await store.updateKey('_meta', (meta) => ({
      ...meta,
      firedKeys: { ...meta.firedKeys, [occurrenceKey]: nowMs },
    }));

    try {
      await notify({
        entityType,
        entityId,
        title,
        message,
        occurrenceKey,
        silent: Boolean(settings.silentNotifications),
        isSnooze,
        isTest: false,
      });
    } catch (err) {
      // Release the claim so the next check can retry within the catch-up window
      await store.updateKey('_meta', (meta) => {
        const firedKeys = { ...meta.firedKeys };
        delete firedKeys[occurrenceKey];
        return { ...meta, firedKeys };
      });
      throw err;
    }

    onReminderFired?.({
      entityType,
      entityId,
      title,
      message,
      occurrenceKey,
      defaultSnoozeMin: settings.defaultSnoozeMin || FALLBACK_SNOOZE_MIN,
    });
  }

  async function runCheck(nowMs) {
    await pruneMeta(nowMs);
    const data = store.get();
    const settings = data.settings || {};

    try {
      onBadgeUpdate?.({
        overdueCount: countOverdueTasks(data.tasks, nowMs),
        pendingCount: countPendingTasks(data.tasks, nowMs),
      });
    } catch (err) {
      console.error('[scheduler] badge update failed:', err);
    }

    const quiet = isInQuietHours(new Date(nowMs), settings.quietHours);
    for (const event of computeDueEvents(data, nowMs)) {
      if (quiet && !event.isSnooze) continue;
      try {
        await fireEvent(event, settings, nowMs);
      } catch (err) {
        console.error('[scheduler] reminder failed:', event.occurrenceKey, err);
      }
    }

    if (!quiet) {
      const missed = findMissedSummaryEvents(store.get(), nowMs);
      if (missed.length > 0) {
        const fresh = [];
        await store.updateKey('_meta', (meta) => {
          const nextFired = { ...meta.firedKeys };
          for (const ev of missed) {
            if (Object.hasOwn(nextFired, ev.occurrenceKey)) continue;
            nextFired[ev.occurrenceKey] = nowMs;
            fresh.push(ev);
          }
          return fresh.length > 0 ? { ...meta, firedKeys: nextFired } : undefined;
        });
        if (fresh.length > 0) {
          const preview = fresh.slice(0, 3).map((e) => e.entityTitle).filter(Boolean).join(' • ');
          const extra = fresh.length > 3 ? ` và ${fresh.length - 3} mục khác` : '';
          const title = `Bạn đã lỡ ${fresh.length} nhắc nhở`;
          const message = `${preview}${extra}`;
          const occurrenceKey = `missed:${nowMs}`;
          try {
            await notify({
              entityType: 'summary',
              entityId: null,
              title,
              message,
              occurrenceKey,
              silent: Boolean(settings.silentNotifications),
              isSnooze: false,
              isTest: false,
            });
          } catch (err) {
            console.error('[scheduler] missed summary failed:', err);
          }
          onReminderFired?.({
            entityType: 'summary',
            entityId: null,
            title,
            message,
            occurrenceKey,
            defaultSnoozeMin: settings.defaultSnoozeMin || FALLBACK_SNOOZE_MIN,
          });
        }
      }
    }
  }

  /** Checks are serialized: concurrent triggers queue up instead of double-firing. */
  function checkNow(nowMs) {
    const run = checkChain.then(() => runCheck(Number.isFinite(nowMs) ? nowMs : Date.now()));
    checkChain = run.catch(() => {});
    return run;
  }

  function triggerCheck() {
    checkNow().catch((err) => console.error('[scheduler] check failed:', err));
  }

  function start() {
    if (timer) return;
    unsubscribe = store.onChange((_changes, changedKeys) => {
      if (changedKeys.some((key) => TRIGGER_KEYS.includes(key))) triggerCheck();
    });
    timer = setInterval(triggerCheck, CHECK_INTERVAL_MS);
    triggerCheck();
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    unsubscribe?.();
    unsubscribe = null;
  }

  async function sendTestNotification() {
    await notify({
      entityType: 'test',
      entityId: null,
      title: 'Thông báo thử nghiệm',
      message: 'Thông báo đang hoạt động. Bạn sẽ nhận được nhắc việc và lịch học tại đây.',
      occurrenceKey: `test:${Date.now()}`,
      silent: Boolean(getSettings().silentNotifications),
      isSnooze: false,
      isTest: true,
    });
  }

  /** Resolves to false when the task no longer exists. */
  async function patchTask(taskId, buildPatch) {
    let found = false;
    await store.updateKey('tasks', (tasks) => {
      const index = tasks.findIndex((t) => t.id === taskId);
      if (index === -1) return undefined;
      found = true;
      tasks[index] = { ...tasks[index], ...buildPatch(tasks[index]), updatedAt: Date.now() };
      return tasks;
    });
    return found;
  }

  function markTaskDone(taskId) {
    return patchTask(taskId, (task) => (
      task.kind === 'daily_habit'
        ? { lastCompletedDate: toDateStr(new Date()), snoozedUntil: null }
        : { status: 'done', snoozedUntil: null }
    ));
  }

  function snoozeTask(taskId, minutes) {
    const requested = Number(minutes);
    const snoozeMin = Number.isFinite(requested) && requested > 0
      ? requested
      : getSettings().defaultSnoozeMin || FALLBACK_SNOOZE_MIN;
    // Rounded because the renderer schema stores whole milliseconds and the value is part of the key
    return patchTask(taskId, () => ({ snoozedUntil: Math.round(Date.now() + snoozeMin * MINUTE_MS) }));
  }

  return { start, stop, checkNow, sendTestNotification, markTaskDone, snoozeTask };
}

module.exports = {
  createScheduler,
  computeDueEvents,
  findMissedSummaryEvents,
  adjustTriggerForQuietHours,
  countOverdueTasks,
  isInQuietHours,
  pruneFiredKeys,
  parseLocalDateTime,
  toDateStr,
  getIsoWeekday,
  getSemesterWeekNumber,
  isDateHoliday,
  isScheduleItemActiveOnDate,
  CATCHUP_WINDOW_MIN,
  FIRED_KEYS_RETENTION_DAYS,
};
