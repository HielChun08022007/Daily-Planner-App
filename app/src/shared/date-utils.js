import { DAY_LABELS } from './constants.js';

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function toDateStr(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function toTimeStr(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function toLocalIsoMinute(date = new Date()) {
  return `${toDateStr(date)}T${toTimeStr(date)}`;
}

export function getMonthStr(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

export function parseDateStr(dateStr) {
  if (typeof dateStr !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  return d;
}

export function parseLocalDateTime(isoMinute) {
  if (typeof isoMinute !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(isoMinute.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (hour > 23 || minute > 59) return null;
  const d = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  return d;
}

export function parseTimeToMinutes(timeStr) {
  if (typeof timeStr !== 'string') return null;
  const match = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function isValidDateStr(dateStr) {
  return parseDateStr(dateStr) !== null;
}

export function isValidTimeStr(timeStr) {
  return parseTimeToMinutes(timeStr) !== null;
}

export function getIsoWeekday(date = new Date()) {
  const d = date instanceof Date ? date : parseDateStr(date) || new Date(date);
  const day = d.getDay();
  return day === 0 ? 7 : day;
}

export function addDays(dateStr, deltaDays) {
  const base = typeof dateStr === 'string' ? parseDateStr(dateStr) : new Date(dateStr);
  if (!base) return toDateStr(new Date());
  base.setDate(base.getDate() + Number(deltaDays || 0));
  return toDateStr(base);
}

export function getWeekStartStr(dateOrStr = new Date()) {
  const d = typeof dateOrStr === 'string' ? parseDateStr(dateOrStr) : new Date(dateOrStr);
  if (!d) return getWeekStartStr(new Date());
  const isoDay = getIsoWeekday(d);
  d.setDate(d.getDate() - (isoDay - 1));
  return toDateStr(d);
}

export function formatViDate(dateOrStr = new Date()) {
  const d = typeof dateOrStr === 'string' ? (parseDateStr(dateOrStr) || new Date(dateOrStr)) : dateOrStr;
  const iso = getIsoWeekday(d);
  return `${DAY_LABELS[iso]}, ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export function formatViShortDate(dateOrStr = new Date()) {
  const d = typeof dateOrStr === 'string' ? (parseDateStr(dateOrStr) || new Date(dateOrStr)) : dateOrStr;
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
}

export function formatViDateTime(isoMinute) {
  const d = parseLocalDateTime(isoMinute);
  if (!d) return '';
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function isInQuietHours(date, quietHours) {
  if (!quietHours || !quietHours.enabled) return false;
  const startMin = parseTimeToMinutes(quietHours.start);
  const endMin = parseTimeToMinutes(quietHours.end);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const d = date instanceof Date ? date : new Date(date);
  const curMin = d.getHours() * 60 + d.getMinutes();

  if (startMin < endMin) {
    // Same-day window (e.g. 13:00 -> 14:30)
    return curMin >= startMin && curMin < endMin;
  }
  // Overnight wrap-around (e.g. 23:00 -> 06:30)
  return curMin >= startMin || curMin < endMin;
}

/**
 * Moves a trigger that falls inside quiet hours to 1 minute before they start (when the event
 * itself happens before they end), or to the exact end of quiet hours otherwise.
 */
export function adjustTriggerForQuietHours(triggerMs, eventMs, quietHours, nowMs = Date.now()) {
  const trigger = new Date(triggerMs);
  if (!quietHours?.enabled || !isInQuietHours(trigger, quietHours)) return triggerMs;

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
    const earlyMs = qStartMs - 60_000;
    // Too late to remind before quiet hours: remind right after them instead of dropping it
    return earlyMs >= nowMs - 15 * 60_000 ? earlyMs : qEndMs;
  }
  return qEndMs;
}

/** `'2026-12'` -> `'Tháng 12/2026'`; anything else is returned as a string unchanged. */
export function formatViMonth(monthStr) {
  const str = String(monthStr || '');
  const match = /^(\d{4})-(\d{2})$/.exec(str);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) return str;
  return `Tháng ${match[2]}/${match[1]}`;
}

export function formatCountdown(diffMs) {
  const absMin = Math.max(0, Math.round(Math.abs(diffMs) / 60000));
  if (absMin < 1) return 'ngay bây giờ';
  if (absMin < 60) return `${absMin} phút`;
  const h = Math.floor(absMin / 60);
  const m = absMin % 60;
  return m > 0 ? `${h} giờ ${m} phút` : `${h} giờ`;
}
