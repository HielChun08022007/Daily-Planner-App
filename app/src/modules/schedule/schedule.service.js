import { HCMUT_PERIOD_TABLE, STORAGE_KEYS } from '../../shared/constants.js';
import {
  getIsoWeekday,
  getWeekStartStr,
  isValidDateStr,
  isValidTimeStr,
  parseTimeToMinutes,
  toDateStr,
} from '../../shared/date-utils.js';
import {
  generateId,
  sanitizeHoliday,
  sanitizeScheduleEvent,
  sanitizeScheduleItem,
  sanitizeSemester,
  sanitizeWeeks,
} from '../../shared/schema.js';
import { getKey, isDesktopContext, updateKey } from '../../shared/storage.js';

const DAY_MS = 86_400_000;
const TIMING_FIELDS = ['startPeriod', 'endPeriod', 'startTime', 'endTime'];

function hasPeriod(val) {
  return val !== null && val !== undefined && val !== '';
}

// Errors are captured and rethrown outside the updater so that a validation failure
// never writes to storage nor leaves a rejected promise inside the shared key queue.
async function mutateSchedule(mutator) {
  let error = null;
  let result;
  await updateKey(STORAGE_KEYS.SCHEDULE, async (schedule) => {
    try {
      result = await mutator(schedule);
      return schedule;
    } catch (err) {
      error = err;
      return undefined;
    }
  });
  if (error) throw error;
  return result;
}

function findItemIndex(schedule, id) {
  const index = schedule.items.findIndex((it) => it.id === id);
  if (index === -1) throw new Error('Không tìm thấy môn học này. Có thể nó đã bị xóa.');
  return index;
}

function findEventIndex(schedule, id) {
  const index = schedule.events.findIndex((ev) => ev.id === id);
  if (index === -1) throw new Error('Không tìm thấy lịch thi / học bù này. Có thể nó đã bị xóa.');
  return index;
}

/* ---------- Semester weeks and effective dates (mirrored in electron/scheduler.js) ---------- */

/** Whole days since the epoch, free of time zone and DST effects. */
function toUtcDay(dateStr) {
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

/** 1 for the first week, below 1 before the semester; null when no semester start is set. */
export function getSemesterWeekNumber(semester, dateOrStr = new Date()) {
  if (!semester?.week1Monday || !isValidDateStr(semester.week1Monday)) return null;
  const dateStr = typeof dateOrStr === 'string' ? dateOrStr : toDateStr(dateOrStr);
  if (!isValidDateStr(dateStr)) return null;
  const diffDays = toUtcDay(dateStr) - toUtcDay(getWeekStartStr(semester.week1Monday));
  return Math.floor(diffDays / 7) + 1;
}

export function findHolidayForDate(semester, dateStr) {
  const holidays = Array.isArray(semester?.holidays) ? semester.holidays : [];
  return holidays.find((h) => h.startDate <= dateStr && dateStr <= (h.endDate || h.startDate)) || null;
}

export function isDateHoliday(semester, dateStr) {
  return findHolidayForDate(semester, dateStr) !== null;
}

/** Whether the class takes place on that date. Unrelated to `item.active`, which only mutes reminders. */
export function isScheduleItemActiveOnDate(item, semester, dateStr, { ignoreSkipped = false } = {}) {
  if (getIsoWeekday(dateStr) !== item.dayOfWeek) return false;
  if (!ignoreSkipped && item.skippedDates?.includes(dateStr)) return false;
  if (isDateHoliday(semester, dateStr)) return false;
  const week = getSemesterWeekNumber(semester, dateStr);
  if (week === null) return true;
  if (Array.isArray(item.weeks) && item.weeks.length > 0) return item.weeks.includes(week);
  return week >= 1 && week <= (semester.totalWeeks || 22);
}

/** Classes and dated events of one day, by start time. Holidays never hide an explicit event. */
export function getEffectiveEntriesForDate(schedule, dateStr, { includeSkipped = false } = {}) {
  const classes = (schedule?.items || [])
    .filter((item) => isScheduleItemActiveOnDate(item, schedule.semester, dateStr, { ignoreSkipped: includeSkipped }))
    .map((item) => ({
      entryKind: 'class',
      dateStr,
      skipped: Boolean(item.skippedDates?.includes(dateStr)),
      item,
    }));
  const events = (schedule?.events || [])
    .filter((ev) => ev.date === dateStr)
    .map((ev) => ({ entryKind: 'event', dateStr, skipped: false, item: ev }));
  return [...classes, ...events].sort((a, b) => (
    a.item.startTime.localeCompare(b.item.startTime) || a.item.endTime.localeCompare(b.item.endTime)
  ));
}

function isEveryWeek(weeks) {
  return !Array.isArray(weeks) || weeks.length === 0;
}

/** Weeks in both lists; null when both mean every week. */
export function getSharedWeeks(weeksA, weeksB) {
  if (isEveryWeek(weeksA)) return isEveryWeek(weeksB) ? null : [...weeksB];
  if (isEveryWeek(weeksB)) return [...weeksA];
  return weeksA.filter((w) => weeksB.includes(w));
}

export function weeksOverlap(weeksA, weeksB) {
  const shared = getSharedWeeks(weeksA, weeksB);
  return shared === null || shared.length > 0;
}

/** Trả về { startTime, endTime }, hoặc null nếu khoảng tiết không hợp lệ / không có trong bảng. */
export function resolveTimesFromPeriods(periodTable, startPeriod, endPeriod) {
  if (!Array.isArray(periodTable) || !hasPeriod(startPeriod) || !hasPeriod(endPeriod)) return null;
  const from = Number(startPeriod);
  const to = Number(endPeriod);
  if (!Number.isInteger(from) || !Number.isInteger(to) || to < from) return null;
  const first = periodTable.find((p) => p.period === from);
  const last = periodTable.find((p) => p.period === to);
  if (!first || !last) return null;
  return { startTime: first.start, endTime: last.end };
}

function applyTiming(item, periodTable) {
  const hasStart = hasPeriod(item.startPeriod);
  const hasEnd = hasPeriod(item.endPeriod);
  const next = { ...item };

  if (hasStart !== hasEnd) {
    throw new Error('Vui lòng chọn đủ tiết bắt đầu và tiết kết thúc.');
  }
  if (hasStart) {
    if (Number(item.endPeriod) < Number(item.startPeriod)) {
      throw new Error('Tiết kết thúc phải lớn hơn hoặc bằng tiết bắt đầu.');
    }
    const times = resolveTimesFromPeriods(periodTable, item.startPeriod, item.endPeriod);
    if (!times) throw new Error('Tiết học đã chọn không có trong bảng giờ tiết.');
    Object.assign(next, times);
  } else {
    next.startPeriod = null;
    next.endPeriod = null;
  }

  if (!isValidTimeStr(next.startTime) || !isValidTimeStr(next.endTime)) {
    throw new Error('Vui lòng nhập giờ bắt đầu và giờ kết thúc hợp lệ.');
  }
  if (parseTimeToMinutes(next.endTime) <= parseTimeToMinutes(next.startTime)) {
    throw new Error('Giờ kết thúc phải sau giờ bắt đầu.');
  }
  return next;
}

/** null or undefined means every week. An empty choice is an error: sanitizing would turn it into every week. */
function validateWeeksField(rawWeeks) {
  if (rawWeeks === undefined || rawWeeks === null) return;
  if (sanitizeWeeks(rawWeeks) === null) throw new Error('Chọn ít nhất một tuần.');
}

function hasSpecificWeeks(item) {
  return Array.isArray(item.weeks) && item.weeks.length > 0;
}

/** Sets the semester start sent along with a class; an empty value keeps the current one. */
function applyWeek1Monday(schedule, week1Monday) {
  if (!week1Monday) return;
  if (!isValidDateStr(week1Monday)) throw new Error('Ngày bắt đầu học kỳ không hợp lệ.');
  schedule.semester = sanitizeSemester({ ...schedule.semester, week1Monday });
}

/** Week numbers mean nothing until the semester start is known. */
function requireWeek1ForItem(schedule, item) {
  if (hasSpecificWeeks(item) && !schedule.semester.week1Monday) {
    throw new Error('Vui lòng chọn ngày bắt đầu học kỳ (Tuần 1) khi môn học có tuần riêng.');
  }
}

function finalizeItem(raw) {
  const day = Number(raw.dayOfWeek);
  if (!Number.isInteger(day) || day < 1 || day > 7) {
    throw new Error('Thứ trong tuần không hợp lệ.');
  }
  const item = sanitizeScheduleItem(raw);
  if (!item) throw new Error('Vui lòng nhập tên môn học.');
  return item;
}

function finalizeEvent(raw) {
  if (!isValidDateStr(raw.date)) throw new Error('Vui lòng chọn ngày hợp lệ.');
  const event = sanitizeScheduleEvent(raw);
  if (!event) throw new Error('Vui lòng nhập tên môn học.');
  return event;
}

function mergeChanges(current, changes, periodTable) {
  const merged = { ...current, ...changes, id: current.id };
  if (!TIMING_FIELDS.some((f) => f in changes)) return merged;
  // Explicit times without periods means the entry becomes a free-time one.
  if (!('startPeriod' in changes) && !('endPeriod' in changes)) {
    merged.startPeriod = null;
    merged.endPeriod = null;
  }
  return applyTiming(merged, periodTable);
}

/** Classes on the same day, in a shared week, whose time overlaps `{ dayOfWeek, startTime, endTime, weeks }`. */
export function findOverlappingItems(items, candidate, excludeId = null) {
  const { dayOfWeek, startTime, endTime, weeks } = candidate;
  return items.filter((it) => (
    it.id !== excludeId && it.dayOfWeek === dayOfWeek && startTime < it.endTime && it.startTime < endTime
    && weeksOverlap(weeks, it.weeks)
  ));
}

/** Classes and dated events that overlap `{ date, startTime, endTime }`; none while that is incomplete or reversed. */
export function findOverlappingEntries(schedule, candidate, excludeEventId = null) {
  const { date, startTime, endTime } = candidate;
  if (!isValidDateStr(date) || !startTime || endTime <= startTime) return [];
  return getEffectiveEntriesForDate(schedule, date).filter(({ entryKind, item }) => (
    !(entryKind === 'event' && item.id === excludeEventId) && startTime < item.endTime && item.startTime < endTime
  ));
}

export function getSchedule() {
  return getKey(STORAGE_KEYS.SCHEDULE);
}

export function setDisplayMode(mode) {
  return mutateSchedule((schedule) => {
    if (mode !== 'periods' && mode !== 'time') throw new Error('Chế độ hiển thị không hợp lệ.');
    schedule.mode = mode;
    return mode;
  });
}

function validatePeriodTable(periodTable) {
  if (!Array.isArray(periodTable) || periodTable.length === 0) {
    throw new Error('Bảng giờ tiết không được để trống.');
  }
  const rows = periodTable
    .map((p) => ({ period: Number(p?.period), start: p?.start, end: p?.end }))
    .sort((a, b) => a.period - b.period);

  rows.forEach((row, i) => {
    if (!Number.isInteger(row.period) || row.period < 1) throw new Error('Số tiết không hợp lệ.');
    if (!isValidTimeStr(row.start) || !isValidTimeStr(row.end)) {
      throw new Error(`Tiết ${row.period}: vui lòng nhập đủ giờ bắt đầu và kết thúc.`);
    }
    if (parseTimeToMinutes(row.end) <= parseTimeToMinutes(row.start)) {
      throw new Error(`Tiết ${row.period}: giờ kết thúc phải sau giờ bắt đầu.`);
    }
    const prev = rows[i - 1];
    if (!prev) return;
    if (prev.period === row.period) throw new Error(`Tiết ${row.period} bị trùng.`);
    if (parseTimeToMinutes(row.start) < parseTimeToMinutes(prev.end)) {
      throw new Error(`Tiết ${row.period} phải bắt đầu sau khi tiết ${prev.period} kết thúc.`);
    }
  });
  return rows;
}

function syncTimes(entries, rows) {
  let syncedCount = 0;
  const synced = entries.map((entry) => {
    const times = resolveTimesFromPeriods(rows, entry.startPeriod, entry.endPeriod);
    if (!times || (times.startTime === entry.startTime && times.endTime === entry.endTime)) return entry;
    syncedCount++;
    return { ...entry, ...times, updatedAt: Date.now() };
  });
  return { synced, syncedCount };
}

function replacePeriodTable(schedule, periodTable) {
  const rows = validatePeriodTable(periodTable);
  const items = syncTimes(schedule.items, rows);
  const events = syncTimes(schedule.events, rows);
  schedule.periodTable = rows;
  schedule.items = items.synced;
  schedule.events = events.synced;
  return { periodTable: rows, syncedCount: items.syncedCount, syncedEventCount: events.syncedCount };
}

/** Lưu bảng giờ tiết và đồng bộ lại startTime/endTime của các môn và lịch thi / học bù xếp theo tiết. */
export function updatePeriodTable(periodTable) {
  return mutateSchedule((schedule) => replacePeriodTable(schedule, periodTable));
}

export function applyHcmutPeriodPreset() {
  return updatePeriodTable(HCMUT_PERIOD_TABLE);
}

export function updateSemester(patch) {
  return mutateSchedule((schedule) => {
    const changes = patch || {};
    if (changes.week1Monday && !isValidDateStr(changes.week1Monday)) {
      throw new Error('Ngày bắt đầu học kỳ không hợp lệ.');
    }
    if (Array.isArray(changes.holidays) && changes.holidays.some((h) => !sanitizeHoliday(h))) {
      throw new Error('Có ngày nghỉ lễ chưa chọn ngày hợp lệ.');
    }
    const nextSemester = sanitizeSemester({ ...schedule.semester, ...changes });
    if (!nextSemester.week1Monday && schedule.items.some(hasSpecificWeeks)) {
      throw new Error('Đang có môn xếp theo tuần riêng nên không thể bỏ trống ngày bắt đầu học kỳ.');
    }
    schedule.semester = nextSemester;
    return schedule.semester;
  });
}

/** An optional `week1Monday` in the payload sets the semester start in the same write. */
export function addScheduleItem(payload) {
  return mutateSchedule((schedule) => {
    const { id: _ignoredId, week1Monday, ...data } = payload || {};
    validateWeeksField(data.weeks);
    applyWeek1Monday(schedule, week1Monday);
    const item = finalizeItem({ ...applyTiming(data, schedule.periodTable), updatedAt: Date.now() });
    requireWeek1ForItem(schedule, item);
    schedule.items.push(item);
    return item;
  });
}

/** An optional `week1Monday` in the patch sets the semester start in the same write. */
export function updateScheduleItem(id, patch) {
  return mutateSchedule((schedule) => {
    const index = findItemIndex(schedule, id);
    const { week1Monday, ...changes } = patch || {};
    if ('weeks' in changes) validateWeeksField(changes.weeks);
    applyWeek1Monday(schedule, week1Monday);
    const merged = mergeChanges(schedule.items[index], changes, schedule.periodTable);
    const item = finalizeItem({ ...merged, updatedAt: Date.now() });
    requireWeek1ForItem(schedule, item);
    schedule.items[index] = item;
    return item;
  });
}

export function deleteScheduleItem(id) {
  return mutateSchedule((schedule) => {
    const index = findItemIndex(schedule, id);
    return schedule.items.splice(index, 1)[0];
  });
}

export function toggleItemActive(id) {
  return mutateSchedule((schedule) => {
    const item = schedule.items[findItemIndex(schedule, id)];
    item.active = !item.active;
    item.updatedAt = Date.now();
    return item;
  });
}

/** Đánh dấu nghỉ riêng một buổi, hoặc bỏ đánh dấu nếu buổi đó đang được nghỉ. */
export function toggleSkipDate(itemId, dateStr) {
  return mutateSchedule((schedule) => {
    if (!isValidDateStr(dateStr)) throw new Error('Ngày nghỉ không hợp lệ.');
    const date = dateStr.trim();
    const item = schedule.items[findItemIndex(schedule, itemId)];
    item.skippedDates = item.skippedDates.includes(date)
      ? item.skippedDates.filter((d) => d !== date)
      : [...item.skippedDates, date].sort();
    item.updatedAt = Date.now();
    return item;
  });
}

/* ---------- Exams and make-up classes ---------- */

export function addScheduleEvent(payload) {
  return mutateSchedule((schedule) => {
    const { id: _ignoredId, ...data } = payload || {};
    const event = finalizeEvent({ ...applyTiming(data, schedule.periodTable), updatedAt: Date.now() });
    schedule.events.push(event);
    return event;
  });
}

export function updateScheduleEvent(id, patch) {
  return mutateSchedule((schedule) => {
    const index = findEventIndex(schedule, id);
    const merged = mergeChanges(schedule.events[index], patch || {}, schedule.periodTable);
    schedule.events[index] = finalizeEvent({ ...merged, updatedAt: Date.now() });
    return schedule.events[index];
  });
}

export function deleteScheduleEvent(id) {
  return mutateSchedule((schedule) => schedule.events.splice(findEventIndex(schedule, id), 1)[0]);
}

export function toggleEventActive(id) {
  return mutateSchedule((schedule) => {
    const event = schedule.events[findEventIndex(schedule, id)];
    event.active = !event.active;
    event.updatedAt = Date.now();
    return event;
  });
}

/* ---------- Import ---------- */

/** Desktop only. Throws when the copy cannot be saved, so the caller never replaces unsaved data. */
async function saveBackupBeforeImport() {
  if (!isDesktopContext()) return undefined;
  let res;
  try {
    res = await window.desktopApi.saveAutoBackup('before-import');
  } catch (err) {
    res = { ok: false, error: err };
  }
  if (!res?.ok) {
    console.error('[schedule] backup before import failed:', res?.error);
    throw new Error('Không thể tự lưu bản sao lưu nên thời khóa biểu hiện tại được giữ nguyên.');
  }
  return res.filename;
}

function entrySignature(entry) {
  return JSON.stringify([
    entry.courseCode, entry.subject, entry.classType, entry.group, entry.kind, entry.dayOfWeek, entry.date,
    entry.startTime, entry.endTime, entry.room, entry.weeks,
  ]);
}

/** Appends the entries that `existing` does not have yet; ids stay unique. */
function appendNew(existing, incoming, idPrefix) {
  const signatures = new Set(existing.map(entrySignature));
  const ids = new Set(existing.map((entry) => entry.id));
  const added = [];
  for (const entry of incoming) {
    const signature = entrySignature(entry);
    if (signatures.has(signature)) continue;
    const id = ids.has(entry.id) ? generateId(idPrefix) : entry.id;
    signatures.add(signature);
    ids.add(id);
    added.push({ ...entry, id });
  }
  return { list: [...existing, ...added], addedCount: added.length };
}

/**
 * `mode`: 'replace' drops the current classes and events, 'merge' adds to them (identical entries are
 * skipped). A null `semester` or `periodTable` keeps the current one.
 */
export function importSchedulePayload({
  items = [], events = [], semester = null, periodTable = null, mode = 'replace',
} = {}) {
  return mutateSchedule(async (schedule) => {
    if (mode !== 'replace' && mode !== 'merge') throw new Error('Cách nhập thời khóa biểu không hợp lệ.');
    for (const raw of items || []) validateWeeksField(raw?.weeks);
    const updatedAt = Date.now();
    const prepare = (list, sanitize) => (list || [])
      .map(sanitize)
      .filter(Boolean)
      .map((entry) => ({ ...entry, updatedAt }));
    const newItems = prepare(items, sanitizeScheduleItem);
    const newEvents = prepare(events, sanitizeScheduleEvent);
    const isReplace = mode === 'replace';
    if (isReplace && newItems.length === 0 && newEvents.length === 0) {
      throw new Error('Không có buổi học nào để nhập. Thời khóa biểu hiện tại được giữ nguyên.');
    }
    if (periodTable) validatePeriodTable(periodTable);
    if (semester?.week1Monday && !isValidDateStr(semester.week1Monday)) {
      throw new Error('Ngày bắt đầu học kỳ không hợp lệ.');
    }
    const effectiveWeek1 = semester?.week1Monday
      ? getWeekStartStr(semester.week1Monday)
      : schedule.semester.week1Monday;
    const resultingItems = isReplace ? newItems : [...schedule.items, ...newItems];
    if (!effectiveWeek1 && resultingItems.some(hasSpecificWeeks)) {
      throw new Error('Vui lòng chọn ngày bắt đầu học kỳ (Tuần 1) khi nhập môn có tuần riêng.');
    }

    let backupFile;
    if (isReplace && (schedule.items.length > 0 || schedule.events.length > 0)) {
      backupFile = await saveBackupBeforeImport();
    }

    if (isReplace) {
      schedule.items = [];
      schedule.events = [];
    }
    if (periodTable) replacePeriodTable(schedule, periodTable);
    if (semester) {
      schedule.semester = sanitizeSemester({ ...schedule.semester, ...semester, week1Monday: effectiveWeek1 });
    }
    const mergedItems = appendNew(schedule.items, newItems, 's');
    const mergedEvents = appendNew(schedule.events, newEvents, 'sev');
    schedule.items = mergedItems.list;
    schedule.events = mergedEvents.list;
    return { itemCount: mergedItems.addedCount, eventCount: mergedEvents.addedCount, backupFile };
  });
}

/**
 * currentClass/nextClass xét mọi môn diễn ra trong ngày, kể cả lịch thi / học bù: tắt nhắc (active = false)
 * chỉ tắt thông báo, không ẩn môn học.
 * diffMs: số ms đến khi nextClass bắt đầu (null nếu không còn môn nào).
 */
export function getTodayScheduleStatus(schedule, nowDate = new Date()) {
  const now = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const todayItems = getEffectiveEntriesForDate(schedule, toDateStr(now)).map((entry) => entry.item);

  const at = (timeStr) => {
    const min = parseTimeToMinutes(timeStr);
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(min / 60), min % 60).getTime();
  };
  const nowMs = now.getTime();
  const currentClass = todayItems.find((it) => at(it.startTime) <= nowMs && nowMs < at(it.endTime)) || null;
  const nextClass = todayItems.find((it) => at(it.startTime) > nowMs) || null;

  return {
    todayItems,
    currentClass,
    nextClass,
    diffMs: nextClass ? at(nextClass.startTime) - nowMs : null,
  };
}
