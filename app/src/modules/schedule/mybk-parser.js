import { HCMUT_PERIOD_TABLE, SCHEDULE_COLORS } from '../../shared/constants.js';
import { addDays, getIsoWeekday, getWeekStartStr, isValidDateStr, isValidTimeStr, parseDateStr } from '../../shared/date-utils.js';
import { DEFAULT_EVENT_REMIND_OFFSETS } from '../../shared/remind-offsets.js';
import { sanitizeScheduleEvent, sanitizeScheduleItem } from '../../shared/schema.js';

const DAY_MS = 86_400_000;
const MAX_WEEK = 30;
const MAX_PERIOD = 15;
const VN_UTC_OFFSET_MS = 7 * 3_600_000;
const EVERY_WEEK_WORDS = ['mọi tuần', 'moi tuan', 'all', 'tất cả', 'tat ca'];
const EVEN_WORDS = ['chẵn', 'chan', 'even'];
const ODD_WORDS = ['lẻ', 'le', 'odd'];

function toSortedUnique(numbers) {
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/** Same course, same color. */
function createColorPicker() {
  const colors = new Map();
  return (key) => {
    if (!colors.has(key)) colors.set(key, SCHEDULE_COLORS[colors.size % SCHEDULE_COLORS.length]);
    return colors.get(key);
  };
}

/** BK.B* and H* are Dĩ An (campus 2); A*, B*, C* are Lý Thường Kiệt (campus 1). */
function inferCampus(room) {
  if (/^(?:BK\.B|H)\d/i.test(room)) return '2';
  return /^[ABC]\d/i.test(room) ? '1' : '';
}

/* ---------- Weeks and periods ---------- */

/** `123--6789-12345678---`: the position of a digit is its week, the digit is only the last figure. */
function isPositionalWeekString(s) {
  return /^[\d-]{6,40}$/.test(s) && (
    s.includes('--') || s.startsWith('-') || s.endsWith('-')
    || [...s].every((ch, i) => ch === '-' || Number(ch) === (i + 1) % 10)
  );
}

/** Returns sorted week numbers, or null for every week. Throws when no week can be read. */
export function parseMyBkWeekString(input, totalWeeks = 22) {
  const s = String(input ?? '').normalize('NFC').trim().toLowerCase();
  if (!s || EVERY_WEEK_WORDS.includes(s)) return null;

  const allWeeks = Array.from({ length: totalWeeks }, (_, i) => i + 1);
  let weeks = [];
  if (EVEN_WORDS.includes(s)) {
    weeks = allWeeks.filter((w) => w % 2 === 0);
  } else if (ODD_WORDS.includes(s)) {
    weeks = allWeeks.filter((w) => w % 2 === 1);
  } else if (isPositionalWeekString(s)) {
    weeks = [...s].flatMap((ch, i) => (/\d/.test(ch) ? [i + 1] : []));
  } else {
    const tokens = s
      .replace(/[–—]/g, '-')
      .replace(/tuần|tuan|t(?=\s*\d)/g, ' ')
      .replace(/\s*-\s*/g, '-')
      .split(/[,;\s]+/);
    for (const token of tokens) {
      const match = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(token);
      if (!match) continue;
      const a = Number(match[1]);
      const b = match[2] === undefined ? a : Number(match[2]);
      for (let w = Math.min(a, b); w <= Math.max(a, b); w++) weeks.push(w);
    }
  }

  weeks = toSortedUnique(weeks.filter((w) => w >= 1 && w <= MAX_WEEK));
  // Also reached by a string of dashes only: no week at all must never turn into "every week"
  if (weeks.length === 0) throw new Error('Chọn ít nhất một tuần.');
  return weeks;
}

/** `[1,2,3,6,7]` -> `T1–3, 6–7`. */
export function formatWeeksCompact(weeks) {
  if (!Array.isArray(weeks) || weeks.length === 0) return 'Mọi tuần';
  const runs = [];
  for (const w of toSortedUnique(weeks)) {
    const last = runs[runs.length - 1];
    if (last && last[1] === w - 1) last[1] = w;
    else runs.push([w, w]);
  }
  return `T${runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ')}`;
}

/** `- - - 4 5 - -` or `4-5` -> `{ startPeriod: 4, endPeriod: 5 }`. */
export function parseMyBkPeriodString(str) {
  const periods = (String(str ?? '').match(/\d+/g) || [])
    .map(Number)
    .filter((n) => n >= 1 && n <= MAX_PERIOD);
  if (periods.length === 0) return null;
  return { startPeriod: Math.min(...periods), endPeriod: Math.max(...periods) };
}

/* ---------- Pasted MyBK text ---------- */

const COURSE_HEADER = /^(?:\d{1,3}[\s.)]+)?([A-Z]{2,4}\d{3,5}[A-Z]?)\s*[-–—]\s*(\S.*)$/;
const GROUP = /^(?:[Nn]hóm(?:\s*(?:lớp|tổ))?\s*:?\s*)?([A-Z]{1,3}\d{1,3}[A-Z]?)(?:_([A-Z]{1,3}\d{1,3}[A-Z]?))?(?=\s|$)/;
const LT_GROUP = /nhóm\s*(?:lt|lý thuyết)\s*:?\s*([a-z]{1,3}\d{1,3}[a-z]?)/i;
const BT_GROUP = /nhóm\s*(?:bt\s*\/\s*tn|bt|tn|bài tập|thí nghiệm)\s*:?\s*([a-z]{1,3}\d{1,3}[a-z]?)/i;
const DAY_ROW = /^(?:Thứ\s*([2-7])|Chủ nhật|CN)(?=\s|$)/i;
const BT_MARKER = /^(?:x|×|✓|✔|BT\/TN|BT|TN)$/i;

function readGroups(course, text) {
  const lt = LT_GROUP.exec(text);
  const bt = BT_GROUP.exec(text);
  if (lt || bt) {
    if (lt) course.ltGroup = lt[1].toUpperCase();
    if (bt) course.btGroup = bt[1].toUpperCase();
    return true;
  }
  const match = GROUP.exec(text);
  if (!match) return false;
  course.ltGroup = match[1];
  course.btGroup = match[2] || '';
  return true;
}

function readCourseHeader(line) {
  const match = COURSE_HEADER.exec(line);
  if (!match) return null;
  const [firstCell, ...cells] = match[2].split('\t').map((cell) => cell.trim());
  const course = { courseCode: match[1], subject: firstCell, credits: null, ltGroup: '', btGroup: '', rows: [] };

  // Without tabs only a decimal is a credit count, so that "Giải tích 1" keeps its number
  const inline = /^(.*\S)\s+(\d{1,2}\.\d+)(?:\s+(\S.*))?$/.exec(firstCell);
  if (inline) {
    course.subject = inline[1];
    course.credits = Number(inline[2]);
    if (inline[3]) readGroups(course, inline[3]);
  }
  for (const cell of cells) {
    if (course.credits === null && /^\d{1,2}(?:\.\d+)?$/.test(cell)) course.credits = Number(cell);
    else if (!course.ltGroup) readGroups(course, cell);
  }
  return course;
}

function hasWeekString(text) {
  return text.split(/\s+/).some((token) => /\d/.test(token) && isPositionalWeekString(token));
}

/** Groups the pasted lines into courses, each with the raw text of its class rows. */
function splitCourses(rawText) {
  const lines = String(rawText ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    // Each class row starts its own line, even when it was copied next to other cells
    .replace(/Thứ\s*([2-7])(?!\d)/gi, '\nThứ $1')
    .replace(/Chủ\s+nhật/gi, '\nChủ nhật')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const courses = [];
  let orphanRows = 0;
  let course = null;
  let row = null; // lines of the class row being read

  for (const line of lines) {
    const header = readCourseHeader(line);
    if (header) {
      // The running number of the next course may be on its own line, right after the last row
      if (row && row.length > 1 && /^\d{1,3}$/.test(row[row.length - 1])) row.pop();
      course = header;
      courses.push(course);
      row = null;
    } else if (DAY_ROW.test(line)) {
      row = [line];
      if (course) course.rows.push(row);
      else orphanRows++;
    } else if (course && /^nhóm/i.test(line)) {
      readGroups(course, line);
      row = null;
    } else if (row) {
      // Cells copied one per line belong to the row until its week string has been read
      if (!hasWeekString(row.join(' ')) || BT_MARKER.test(line)) row.push(line);
    } else if (course) {
      const credits = /^(?:tín chỉ\s*:?\s*)?(\d{1,2}(?:\.\d+)?)$/i.exec(line);
      if (credits && course.credits === null) course.credits = Number(credits[1]);
      else if (!course.ltGroup) readGroups(course, line);
    }
  }
  return { courses, orphanRows };
}

function parseClassRow(rowText) {
  const day = DAY_ROW.exec(rowText);
  const tokens = rowText
    .slice(day[0].length)
    .replace(/[–—]/g, '-')
    .replace(/(?:cơ sở|cs)\s*:?\s*([12])(?!\d)/gi, ' CS$1 ')
    .replace(/(?:tiết|phòng|tuần(?:\s*học)?)\s*:?/gi, ' ')
    .split(/\s+/)
    .filter(Boolean);

  let i = 0;
  if (/^\d{1,2}-\d{1,2}$/.test(tokens[0] || '')) {
    i = 1;
  } else {
    while (i < tokens.length && i < MAX_PERIOD && (tokens[i] === '-' || /^(?:[1-9]|1[0-5])$/.test(tokens[i]))) i++;
  }

  const result = {
    dayOfWeek: day[1] ? Number(day[1]) - 1 : 7,
    periods: parseMyBkPeriodString(tokens.slice(0, i).join(' ')),
    room: '',
    campus: '',
    classType: 'LT',
    weekText: '',
    hasNoWeeks: false,
  };
  const looseWeeks = [];
  for (const token of tokens.slice(i)) {
    if (/^-+$/.test(token)) {
      // A short run of dashes is an unassigned room; a long one is a week string without any class
      if (token.length >= 20) result.hasNoWeeks = true;
    } else if (isPositionalWeekString(token)) {
      result.weekText ||= token;
    } else if (BT_MARKER.test(token)) {
      result.classType = 'BT/TN';
    } else if (/^CS[12]$/i.test(token)) {
      result.campus = token[2];
    } else if (/^T?\d[\d,;-]*$/i.test(token)) {
      if (!result.campus && !result.weekText && looseWeeks.length === 0 && /^[12]$/.test(token)) result.campus = token;
      else looseWeeks.push(token);
    } else if (!result.room && /^[A-Z]/i.test(token) && !/^LT$/i.test(token)) {
      result.room = token;
    }
  }
  result.weekText ||= looseWeeks.join(' ');
  result.campus ||= inferCampus(result.room);
  return result;
}

/** Reads a timetable copied from MyBK. Rows that cannot be read are reported in `warnings`. */
export function parseMyBkText(rawText, periodTable = HCMUT_PERIOD_TABLE) {
  const { courses, orphanRows } = splitCourses(rawText);
  const pickColor = createColorPicker();
  const items = [];
  const warnings = [];
  if (orphanRows > 0) warnings.push(`Bỏ qua ${orphanRows} buổi học không rõ thuộc môn nào.`);

  for (const course of courses) {
    const { courseCode, subject, credits, ltGroup, btGroup } = course;
    if (course.rows.length === 0) warnings.push(`${courseCode}: không tìm thấy buổi học nào.`);

    for (const lines of course.rows) {
      const row = parseClassRow(lines.join(' '));
      const label = `${courseCode} (${DAY_ROW.exec(lines[0])[0]})`;
      if (!row.periods) {
        warnings.push(`${label}: không đọc được tiết học, đã bỏ qua.`);
        continue;
      }
      const first = periodTable.find((p) => p.period === row.periods.startPeriod);
      const last = periodTable.find((p) => p.period === row.periods.endPeriod);
      if (!first || !last) {
        warnings.push(`${label}: tiết học không có trong bảng giờ tiết, đã bỏ qua.`);
        continue;
      }
      if (row.hasNoWeeks && !row.weekText) {
        warnings.push(`${label}: chưa có tuần học nào, đã bỏ qua.`);
        continue;
      }
      let weeks = null;
      try {
        weeks = parseMyBkWeekString(row.weekText);
      } catch {
        warnings.push(`${label}: không đọc được tuần học "${row.weekText}", đã bỏ qua.`);
        continue;
      }
      if (!weeks) warnings.push(`${label}: không thấy tuần học nên tạm xếp mọi tuần.`);

      items.push(sanitizeScheduleItem({
        dayOfWeek: row.dayOfWeek,
        ...row.periods,
        startTime: first.start,
        endTime: last.end,
        subject,
        courseCode,
        credits,
        room: row.room,
        campus: row.campus,
        classType: row.classType,
        group: (row.classType === 'BT/TN' && btGroup) || ltGroup,
        weeks,
        color: pickColor(courseCode),
      }));
    }
  }

  if (items.length === 0) warnings.push('Không nhận diện được buổi học nào trong nội dung đã dán.');
  return { items, courseCount: new Set(items.map((it) => it.courseCode)).size, warnings };
}

/* ---------- iCalendar ---------- */

const ICS_DAYS = Object.freeze({ MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 });
// Unicode-aware: with a plain \b, "Thiết kế" would count as "thi"
const EXAM_SUMMARY = /(?<![\p{L}\p{N}])thi(?![\p{L}\p{N}])|exam|kiểm tra/iu;

function unescapeIcsText(value) {
  return value.replace(/\\([nN,;\\])/g, (_, ch) => (ch.toLowerCase() === 'n' ? '\n' : ch));
}

/**
 * Vietnam wall-clock `{ dateStr, timeStr, dayShift }`; `timeStr` is null for all-day values.
 * `dayShift` is 1 when the conversion from UTC moved the value to the next day.
 */
function parseIcsDate(value, tzid = '') {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(?:\d{2})?(Z)?)?$/.exec(value.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, z] = match;
  const rawDateStr = `${year}-${month}-${day}`;
  if (!isValidDateStr(rawDateStr)) return null;
  if (hour === undefined) return { dateStr: rawDateStr, timeStr: null, dayShift: 0 };
  if (!isValidTimeStr(`${hour}:${minute}`)) return null;
  if (!z && !/^(?:Etc\/)?UTC$/i.test(tzid)) return { dateStr: rawDateStr, timeStr: `${hour}:${minute}`, dayShift: 0 };

  const utcMs = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
  const local = new Date(utcMs + VN_UTC_OFFSET_MS).toISOString();
  const dateStr = local.slice(0, 10);
  return { dateStr, timeStr: local.slice(11, 16), dayShift: dateStr === rawDateStr ? 0 : 1 };
}

function readVevents(icsText) {
  const lines = String(icsText ?? '').replace(/\r?\n[ \t]/g, '').normalize('NFC').split(/\r?\n/);
  const vevents = [];
  let current = null;
  let nested = 0; // inside e.g. VALARM, which has its own DESCRIPTION

  for (const line of lines) {
    const match = /^([\w-]+)((?:;[^=:;]+=(?:"[^"]*"|[^":;]*))*):(.*)$/.exec(line);
    if (!match) continue;
    const name = match[1].toUpperCase();
    const value = match[3];
    const component = value.trim().toUpperCase();

    if (name === 'BEGIN') {
      if (current) nested++;
      else if (component === 'VEVENT') current = { exdates: [] };
    } else if (name === 'END') {
      if (nested > 0) {
        nested--;
      } else if (current && component === 'VEVENT') {
        vevents.push(current);
        current = null;
      }
    } else if (current && nested === 0) {
      const tzid = /;TZID="?([^";:]+)/i.exec(match[2])?.[1] || '';
      if (name === 'EXDATE') {
        current.exdates.push(...value.split(',').map((v) => parseIcsDate(v, tzid)?.dateStr).filter(Boolean));
      } else if (name === 'DTSTART' || name === 'DTEND' || name === 'RECURRENCE-ID') {
        current[name] = parseIcsDate(value, tzid);
      } else if (name === 'SUMMARY' || name === 'LOCATION' || name === 'DESCRIPTION') {
        current[name] = unescapeIcsText(value).trim();
      } else {
        current[name] = value.trim();
      }
    }
  }
  return vevents;
}

function parseRrule(text) {
  return Object.fromEntries(text.toUpperCase().split(';').map((part) => part.split('=')));
}

/** Dates of a weekly rule, before EXDATE. A rule without an end is cut after `MAX_WEEK` weeks. */
function expandWeekly(start, rule) {
  const interval = Math.max(1, Number.parseInt(rule.INTERVAL, 10) || 1);
  const count = Number.parseInt(rule.COUNT, 10) || Infinity;
  const until = rule.UNTIL ? parseIcsDate(rule.UNTIL) : null;
  const untilKey = until ? `${until.dateStr}T${until.timeStr ?? '23:59'}` : null;
  const byDays = (rule.BYDAY || '')
    .split(',')
    .map((d) => ICS_DAYS[d.slice(-2)])
    .filter(Boolean)
    .map((d) => ((d - 1 + start.dayShift) % 7) + 1);
  const days = byDays.length > 0 ? toSortedUnique(byDays) : [getIsoWeekday(start.dateStr)];
  const maxWeeks = untilKey || count !== Infinity ? 60 : MAX_WEEK;
  const firstMonday = getWeekStartStr(start.dateStr);

  const dates = [];
  for (let w = 0; w < maxWeeks; w += interval) {
    for (const day of days) {
      const dateStr = addDays(firstMonday, w * 7 + day - 1);
      if (dateStr < start.dateStr) continue;
      if (dates.length >= count || (untilKey && `${dateStr}T${start.timeStr}` > untilKey)) return dates;
      dates.push(dateStr);
    }
  }
  return dates;
}

function weekNumberFrom(monday, dateStr) {
  return Math.floor(Math.round((parseDateStr(dateStr) - parseDateStr(monday)) / DAY_MS) / 7) + 1;
}

function readCommonFields(vevent, periodTable) {
  const description = (vevent.DESCRIPTION || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
  const location = vevent.LOCATION || '';
  const room = /^-+$/.test(location) ? '' : location;
  const startTime = vevent.DTSTART.timeStr;
  const endTime = vevent.DTEND.timeStr;
  const startPeriod = periodTable.find((p) => p.start === startTime)?.period;
  const endPeriod = periodTable.find((p) => p.end === endTime)?.period;
  const hasPeriods = startPeriod !== undefined && endPeriod !== undefined && startPeriod <= endPeriod;
  return {
    subject: vevent.SUMMARY,
    courseCode: /mã môn học:\s*(\S+)/i.exec(description)?.[1] || '',
    credits: /tín chỉ:\s*([\d.]+)/i.exec(description)?.[1] ?? null,
    group: /nhóm tổ:\s*(\S+)/i.exec(description)?.[1] || '',
    room,
    campus: inferCampus(room),
    startTime,
    endTime,
    startPeriod: hasPeriods ? startPeriod : null,
    endPeriod: hasPeriods ? endPeriod : null,
  };
}

/**
 * Weekly events become `items`, single ones become `events`. `inferredWeek1Monday` is the Monday
 * that `weeks` is counted from: `week1Monday` when given, else the first week with a weekly class.
 */
export function parseIcsSchedule(icsText, { periodTable = HCMUT_PERIOD_TABLE, week1Monday = null } = {}) {
  const pickColor = createColorPicker();
  const warnings = [];
  const events = [];
  const recurring = [];
  const vevents = readVevents(icsText);

  // An edited occurrence is its own VEVENT and replaces the one generated by the rule
  const replacedDates = new Map();
  for (const v of vevents) {
    if (!v['RECURRENCE-ID'] || !v.UID) continue;
    replacedDates.set(v.UID, [...(replacedDates.get(v.UID) || []), v['RECURRENCE-ID'].dateStr]);
  }

  for (const v of vevents) {
    if (v.STATUS?.toUpperCase() === 'CANCELLED') continue;
    const label = v.SUMMARY || 'Sự kiện không tên';
    if (!v.SUMMARY || !v.DTSTART?.timeStr || !v.DTEND?.timeStr) {
      warnings.push(`${label}: thiếu tên hoặc giờ học, đã bỏ qua.`);
      continue;
    }
    const fields = readCommonFields(v, periodTable);
    if (!v.RRULE) {
      const kind = EXAM_SUMMARY.test(v.SUMMARY) ? 'exam' : 'other';
      const remindOffsets = kind === 'exam' ? [...DEFAULT_EVENT_REMIND_OFFSETS] : [];
      events.push(sanitizeScheduleEvent({ ...fields, kind, date: v.DTSTART.dateStr, remindOffsets }));
      continue;
    }
    const rule = parseRrule(v.RRULE);
    if (rule.FREQ !== 'WEEKLY') {
      warnings.push(`${label}: chỉ hỗ trợ lịch lặp hàng tuần, đã bỏ qua.`);
      continue;
    }
    recurring.push({
      label,
      fields,
      isEndless: !rule.UNTIL && !rule.COUNT,
      firstMonday: getWeekStartStr(v.DTSTART.dateStr),
      dates: expandWeekly(v.DTSTART, rule),
      excluded: new Set([...v.exdates, ...(replacedDates.get(v.UID) || [])]),
    });
  }

  const baseMonday = isValidDateStr(week1Monday)
    ? getWeekStartStr(week1Monday)
    : recurring.map((r) => r.firstMonday).sort()[0] ?? null;

  const items = [];
  for (const { label, fields, isEndless, dates, excluded } of recurring) {
    if (isEndless) warnings.push(`${label}: lịch lặp không có ngày kết thúc, chỉ lấy đến tuần ${MAX_WEEK}.`);
    let outOfRange = 0;
    let added = 0;
    for (const dayOfWeek of toSortedUnique(dates.map((d) => getIsoWeekday(d)))) {
      const dayDates = dates.filter((d) => getIsoWeekday(d) === dayOfWeek);
      const held = dayDates.filter((d) => !excluded.has(d)).map((d) => weekNumberFrom(baseMonday, d));
      const weeks = held.filter((w) => w >= 1 && w <= MAX_WEEK);
      outOfRange += held.length - weeks.length;
      // An empty list would be stored as "every week"
      if (weeks.length === 0) continue;
      items.push(sanitizeScheduleItem({
        ...fields,
        dayOfWeek,
        weeks,
        // Also kept as dates, so an excluded class stays off even when no semester start is set
        skippedDates: dayDates.filter((d) => excluded.has(d)),
        color: pickColor(fields.courseCode || fields.subject),
      }));
      added++;
    }
    if (outOfRange > 0 && !isEndless) {
      warnings.push(`${label}: bỏ qua ${outOfRange} buổi nằm ngoài tuần 1–${MAX_WEEK} của học kỳ.`);
    }
    if (added === 0) warnings.push(`${label}: không có buổi học nào trong học kỳ, đã bỏ qua.`);
  }

  if (items.length === 0 && events.length === 0) warnings.push('Không tìm thấy lịch học nào trong tệp .ics.');
  return { items, events, inferredWeek1Monday: baseMonday, warnings };
}
