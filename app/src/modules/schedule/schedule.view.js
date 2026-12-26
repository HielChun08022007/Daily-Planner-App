import {
  DAY_LABELS,
  DAY_SHORT_LABELS,
  DEFAULT_PERIOD_TABLE,
  DEFAULT_VN_HOLIDAYS_HK262,
  HCMUT_PERIOD_TABLE,
  SCHEDULE_CLASS_TYPES,
  SCHEDULE_COLORS,
  STORAGE_KEYS,
} from '../../shared/constants.js';
import {
  addDays,
  formatCountdown,
  formatViDate,
  formatViShortDate,
  getIsoWeekday,
  getWeekStartStr,
  isValidDateStr,
  parseTimeToMinutes,
  toDateStr,
  toTimeStr,
} from '../../shared/date-utils.js';
import { createCloseGuard, readFields } from '../../shared/close-guard.js';
import { clamp, escapeHtml } from '../../shared/format-utils.js';
import {
  DEFAULT_EVENT_REMIND_OFFSETS,
  formatRemindOffset,
  getRemindOffsets,
  readRemindFields,
  remindChoicesHtml,
} from '../../shared/remind-offsets.js';
import { getKey } from '../../shared/storage.js';
import {
  formatWeeksCompact,
  parseIcsSchedule,
  parseMyBkText,
  parseMyBkWeekString,
} from './mybk-parser.js';
import {
  addScheduleEvent,
  addScheduleItem,
  deleteScheduleEvent,
  deleteScheduleItem,
  findHolidayForDate,
  findOverlappingEntries,
  findOverlappingItems,
  getEffectiveEntriesForDate,
  getSchedule,
  getSemesterWeekNumber,
  getSharedWeeks,
  getTodayScheduleStatus,
  importSchedulePayload,
  isScheduleItemActiveOnDate,
  resolveTimesFromPeriods,
  setDisplayMode,
  toggleEventActive,
  toggleItemActive,
  toggleSkipDate,
  updatePeriodTable,
  updateScheduleEvent,
  updateScheduleItem,
  updateSemester,
} from './schedule.service.js';

const DAYS = [1, 2, 3, 4, 5, 6, 7];
const TICK_MS = 20000;
const SLOT_MIN = 5;
const SLOTS_PER_HOUR = 60 / SLOT_MIN;
const DAY_MIN_WIDTH = 112; // all 7 days fit in the default window
const LANE_MIN_WIDTH = 104;
const CORE_LAST_PERIOD = 12; // later periods are hidden while unused
const MAX_REMIND_MIN = 180;
const MAX_CREDITS = 20;
const MAX_TOTAL_WEEKS = 30;
const PREVIEW_ROWS = 6;
const NEAREST_SESSION_DAYS = 370;
const MIN_GOTO_DATE = '2000-01-01';

const CAMPUS_NAMES = { 1: 'Cơ sở 1 (Lý Thường Kiệt)', 2: 'Cơ sở 2 (Dĩ An)' };
const EVENT_KINDS = {
  exam: { label: 'Lịch thi', badge: 'THI', badgeClass: 'badge-danger', color: '#DC2626' },
  makeup: { label: 'Học bù', badge: 'HỌC BÙ', badgeClass: 'sched-badge-info', color: '#0891B2' },
  other: { label: 'Sự kiện khác', badge: 'SỰ KIỆN', badgeClass: 'badge-neutral', color: '#7C3AED' },
};

const svg = (body, size = 15) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const BELL = '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>';
const ICONS = {
  bellOn: svg(BELL),
  bellOff: svg(`${BELL}<line x1="3" y1="3" x2="21" y2="21"/>`),
  skip: svg('<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4M10 13l4 4M14 13l-4 4"/>'),
  edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
  trash: svg('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>'),
  close: svg('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>', 16),
};

/* ---------- Text helpers ---------- */

function periodLabel(item) {
  if (!item.startPeriod || !item.endPeriod) return '';
  return item.startPeriod === item.endPeriod
    ? `Tiết ${item.startPeriod}`
    : `Tiết ${item.startPeriod}–${item.endPeriod}`;
}

/** `MT1005 · Giải tích 2`, without repeating a code that the subject already contains. */
function courseTitle({ courseCode, subject }) {
  if (!courseCode || subject.toLowerCase().includes(courseCode.toLowerCase())) return subject;
  return `${courseCode} · ${subject}`;
}

/** `'2027-01-11'` -> `'11/01/2027'`. */
function formatFullDate(dateStr) {
  return `${formatViShortDate(dateStr)}/${dateStr.slice(0, 4)}`;
}

function formatWeekRange(weekStart, withYear = true) {
  const format = withYear ? formatFullDate : formatViShortDate;
  return `${format(weekStart)} – ${format(addDays(weekStart, 6))}`;
}

function skipMessage(wasSkipped, dateStr) {
  const day = formatViShortDate(dateStr);
  return wasSkipped ? `Đã khôi phục buổi ${day}.` : `Đã báo nghỉ buổi ${day}.`;
}

function formatRemind(entry) {
  const offsets = getRemindOffsets(entry);
  const early = offsets.filter((minutes) => minutes > 0).map(formatRemindOffset);
  if (early.length === 0) return 'Nhắc đúng giờ';
  return `Nhắc trước ${early.join(', ')}${offsets.includes(0) ? ' và đúng giờ' : ''}`;
}

/** `[1,2,3,6]` -> `1-3, 6`, which parseMyBkWeekString reads back. */
function weeksToInput(weeks) {
  return weeks?.length ? formatWeeksCompact(weeks).slice(1).replace(/–/g, '-') : '';
}

function semesterStart(semester) {
  return semester.week1Monday ? getWeekStartStr(semester.week1Monday) : null;
}

function weekLabel(semester, weekStart) {
  const range = formatWeekRange(weekStart);
  const week = getSemesterWeekNumber(semester, weekStart);
  if (week === null) return range;
  if (week < 1 || week > semester.totalWeeks) return `${range} · Ngoài học kỳ`;
  const shortName = semester.name.replace(/\s*\([^)]*\)$/, '') || 'Học kỳ';
  return `${range} · ${shortName}, Tuần ${week}`;
}

/* ---------- Finding sessions ---------- */

/** Closest class or event outside the viewed week: the next one, or the last one when none follows. */
function findNearestSession(schedule, viewedWeekStart) {
  const firstOn = (dateStr) => getEffectiveEntriesForDate(schedule, dateStr)[0];
  for (let i = 0; i < NEAREST_SESSION_DAYS; i++) {
    const dateStr = addDays(viewedWeekStart, 7 + i);
    const entry = firstOn(dateStr);
    if (entry) return { dateStr, entry };
  }
  for (let i = 1; i <= NEAREST_SESSION_DAYS; i++) {
    const dateStr = addDays(viewedWeekStart, -i);
    const entry = firstOn(dateStr);
    if (entry) return { dateStr, entry };
  }
  return null;
}

/** Monday of the week with the first class of `item`, counted from this week when no semester is set. */
function findFirstSessionWeekStart(item, semester) {
  const week1 = semesterStart(semester);
  const base = week1 || getWeekStartStr();
  const weekCount = week1 ? MAX_TOTAL_WEEKS : Math.ceil(NEAREST_SESSION_DAYS / 7);
  for (let i = 0; i < weekCount; i++) {
    const weekStart = addDays(base, i * 7);
    if (isScheduleItemActiveOnDate(item, semester, addDays(weekStart, item.dayOfWeek - 1))) return weekStart;
  }
  return week1 ? addDays(week1, ((item.weeks?.[0] || 1) - 1) * 7) : base;
}

function campusBadge(campus) {
  if (!campus) return '';
  return `<span class="badge ${campus === '1' ? 'badge-warning' : 'badge-neutral'}" title="${CAMPUS_NAMES[campus]}">CS${campus}</span>`;
}

function kindBadge(kind) {
  const { badge, badgeClass } = EVENT_KINDS[kind];
  return `<span class="badge ${badgeClass}">${badge}</span>`;
}

function iconButton(action, icon, label, name, className = '', extra = '') {
  return `<button type="button" class="sched-icon-btn ${className}" data-action="${action}" title="${label}" aria-label="${label}: ${name}" ${extra}>${icon}</button>`;
}

function bellButton(item, name) {
  const label = item.active ? 'Tắt nhắc' : 'Bật nhắc';
  return iconButton(
    'toggle', item.active ? ICONS.bellOn : ICONS.bellOff, label, name,
    item.active ? 'is-on' : '', `aria-pressed="${item.active}"`
  );
}

/* ---------- Grid layout ---------- */

// Both modes yield: rows (background rows with label + span in tracks), trackCount, and
// placed entries whose range is [from, to) in tracks.
function buildPeriodAxis(periodTable, entries) {
  const findRange = (item) => {
    const first = periodTable.findIndex((p) => p.period === item.startPeriod);
    const last = periodTable.findIndex((p) => p.period === item.endPeriod);
    if (first !== -1 && last >= first) return [first, last + 1];

    // Free-time item: snap to every period it overlaps.
    const hits = periodTable
      .map((p, i) => (item.startTime < p.end && item.endTime > p.start ? i : -1))
      .filter((i) => i !== -1);
    return hits.length > 0 ? [hits[0], hits[hits.length - 1] + 1] : null;
  };

  const ranges = entries.map(({ item }) => findRange(item));
  const visible = [
    ...periodTable.flatMap((p, i) => (p.period <= CORE_LAST_PERIOD ? [[i, i + 1]] : [])),
    ...ranges.filter(Boolean),
  ];
  const from = visible.length > 0 ? Math.min(...visible.map((r) => r[0])) : 0;
  const to = visible.length > 0 ? Math.max(...visible.map((r) => r[1])) : periodTable.length;

  const rows = periodTable.slice(from, to).map((p, i) => ({
    from: i,
    to: i + 1,
    title: `Tiết ${p.period}`,
    sub: `${p.start}–${p.end}`,
  }));
  const extraRow = rows.length;
  if (ranges.includes(null)) rows.push({ from: extraRow, to: extraRow + 1, title: 'Ngoài tiết', sub: '' });
  const placed = entries.map((entry, i) => ({
    ...entry,
    range: ranges[i] ? ranges[i].map((n) => n - from) : [extraRow, extraRow + 1],
  }));
  return { rows, placed, trackCount: rows.length, trackMin: 46 };
}

function buildTimeAxis(entries) {
  const starts = entries.map(({ item }) => parseTimeToMinutes(item.startTime));
  const ends = entries.map(({ item }) => parseTimeToMinutes(item.endTime));
  const fromHour = Math.floor(Math.min(7 * 60, ...starts) / 60);
  const toHour = Math.ceil(Math.max(18 * 60, ...ends) / 60);

  const rows = [];
  for (let h = fromHour; h < toHour; h++) {
    const from = (h - fromHour) * SLOTS_PER_HOUR;
    rows.push({ from, to: from + SLOTS_PER_HOUR, title: `${String(h).padStart(2, '0')}:00`, sub: '' });
  }
  const toSlot = (min) => Math.round((min - fromHour * 60) / SLOT_MIN);
  const trackCount = rows.length * SLOTS_PER_HOUR;
  const placed = entries.map((entry, i) => {
    const from = Math.min(toSlot(starts[i]), trackCount - 1);
    return { ...entry, range: [from, Math.max(from + 1, toSlot(ends[i]))] };
  });
  return { rows, placed, trackCount, trackMin: 5 };
}

const overlaps = (a, b) => a.range[0] < b.range[1] && b.range[0] < a.range[1];

// Overlapping classes on the same day are put side by side in lanes.
function assignLanes(entries) {
  const sorted = [...entries].sort(
    (a, b) => a.range[0] - b.range[0] || a.item.startTime.localeCompare(b.item.startTime)
  );
  const lanes = [];
  for (const entry of sorted) {
    let lane = lanes.findIndex((list) => !list.some((other) => overlaps(entry, other)));
    if (lane === -1) lane = lanes.push([]) - 1;
    lanes[lane].push(entry);
    entry.lane = lane;
  }
  for (const entry of sorted) {
    let end = entry.lane + 1;
    while (end < lanes.length && !lanes[end].some((other) => overlaps(entry, other))) end++;
    entry.laneSpan = end - entry.lane;
  }
  return Math.max(1, lanes.length);
}

function cardHtml(entry, colStart, status, mode, todayStr) {
  const { item, range, entryKind, skipped, dateStr } = entry;
  const isEvent = entryKind === 'event';
  const isToday = dateStr === todayStr && !skipped;
  const isCurrent = isToday && status.currentClass?.id === item.id;
  const isNext = isToday && status.nextClass?.id === item.id;
  const times = `${item.startTime}–${item.endTime}`;
  const periods = periodLabel(item);
  const primary = mode === 'periods' && periods ? periods : times;
  const secondary = mode === 'periods' ? (periods ? times : '') : periods;
  const title = escapeHtml(courseTitle(item));

  const classes = [
    'sched-card',
    isCurrent && 'is-current',
    isNext && 'is-next',
    !item.active && 'is-muted',
    skipped && 'is-skipped',
    isEvent && 'is-event',
    isEvent && `is-${item.kind}`,
  ].filter(Boolean).join(' ');
  const style = [
    `grid-row:${range[0] + 2}/${range[1] + 2}`,
    `grid-column:${colStart + entry.lane}/span ${entry.laneSpan}`,
    `--accent:${escapeHtml(item.color)}`,
  ].join(';');
  const open = `<article class="${classes}" style="${style}" data-entry="${entryKind}" data-id="${escapeHtml(item.id)}" data-date="${dateStr}">`;
  const heading = isEvent
    ? `<button type="button" class="sched-card-subject" data-action="edit" title="Sửa ${title}">${title}</button>`
    : `<button type="button" class="sched-card-subject" data-action="session" title="Xem buổi ${title}">${title}</button>`;
  const timeLine = `<div class="sched-card-time tabular-nums">${primary}${secondary ? `<span>${secondary}</span>` : ''}</div>`;

  if (skipped) {
    return `
    ${open}
      ${heading}
      <div class="sched-card-skipped">Đã báo nghỉ buổi này</div>
      ${timeLine}
      <button type="button" class="btn btn-sm" data-action="skip" aria-label="Học lại buổi này: ${title}">Học lại buổi này</button>
    </article>`;
  }

  const badges = [
    isCurrent && '<span class="badge badge-success"><span class="sched-dot"></span>Đang học</span>',
    isNext && '<span class="badge badge-primary">Sắp tới</span>',
    isEvent && kindBadge(item.kind),
    ['BT/TN', 'BT', 'TN'].includes(item.classType) && `<span class="badge badge-primary">${item.classType}</span>`,
    campusBadge(item.campus),
    item.group && `<span class="badge badge-neutral" title="Nhóm">${escapeHtml(item.group)}</span>`,
  ].filter(Boolean).join('');
  const middleAction = isEvent
    ? iconButton('edit', ICONS.edit, 'Sửa', title)
    : iconButton('skip', ICONS.skip, 'Nghỉ buổi này', title);

  return `
    ${open}
      ${badges ? `<div class="sched-badges">${badges}</div>` : ''}
      ${heading}
      ${timeLine}
      ${item.room ? `<div class="sched-card-room">Phòng ${escapeHtml(item.room)}</div>` : ''}
      ${item.weeks ? `<div class="sched-card-weeks tabular-nums" title="Tuần học">${formatWeeksCompact(item.weeks)}</div>` : ''}
      ${item.note ? `<div class="sched-card-note" title="${escapeHtml(item.note)}">${escapeHtml(item.note)}</div>` : ''}
      <div class="sched-card-actions">
        ${bellButton(item, title)}
        ${middleAction}
        ${iconButton('delete', ICONS.trash, 'Xóa', title, 'is-delete')}
      </div>
    </article>`;
}

function gridHtml(schedule, status, todayStr, weekStart) {
  const weekEntries = DAYS.flatMap((day) => (
    getEffectiveEntriesForDate(schedule, addDays(weekStart, day - 1), { includeSkipped: true })
  ));
  const axis = schedule.mode === 'time'
    ? buildTimeAxis(weekEntries)
    : buildPeriodAxis(schedule.periodTable, weekEntries);

  const columns = ['var(--sched-axis-width)'];
  const parts = ['<div class="sched-corner" style="grid-row:1;grid-column:1"></div>'];
  let col = 2;

  for (const day of DAYS) {
    const dateStr = addDays(weekStart, day - 1);
    const entries = axis.placed.filter((p) => p.dateStr === dateStr);
    const laneCount = assignLanes(entries);
    const laneMin = laneCount === 1 ? DAY_MIN_WIDTH : LANE_MIN_WIDTH;
    columns.push(`repeat(${laneCount}, minmax(${laneMin}px, ${1 / laneCount}fr))`);

    const holiday = findHolidayForDate(schedule.semester, dateStr);
    const dayClass = [dateStr === todayStr && 'is-today', holiday && 'is-holiday'].filter(Boolean).join(' ');
    const holidayText = holiday && (holiday.label === 'Nghỉ lễ' ? 'Nghỉ lễ' : `Nghỉ lễ: ${holiday.label}`);
    const gridCol = `grid-column:${col}/span ${laneCount}`;
    parts.push(`
      <div class="sched-day-head ${dayClass}" style="grid-row:1;${gridCol}" title="${DAY_LABELS[day]}">
        <strong>${DAY_SHORT_LABELS[day]}</strong>
        <span class="tabular-nums">${formatViShortDate(dateStr)}</span>
        ${holiday ? `<span class="sched-holiday">${escapeHtml(holidayText)}</span>` : ''}
      </div>`);
    for (const row of axis.rows) {
      parts.push(`<div class="sched-cell ${dayClass}" style="grid-row:${row.from + 2}/${row.to + 2};${gridCol}"></div>`);
    }
    for (const entry of entries) parts.push(cardHtml(entry, col, status, schedule.mode, todayStr));
    col += laneCount;
  }

  for (const row of axis.rows) {
    parts.push(`
      <div class="sched-axis" style="grid-row:${row.from + 2}/${row.to + 2};grid-column:1">
        <strong>${row.title}</strong>${row.sub ? `<span class="tabular-nums">${row.sub}</span>` : ''}
      </div>`);
  }

  const gridStyle = `grid-template-columns:${columns.join(' ')};grid-template-rows:auto repeat(${axis.trackCount}, minmax(${axis.trackMin}px, auto))`;
  return `<div class="sched-grid" style="${gridStyle}">${parts.join('')}</div>`;
}

/* ---------- Week navigation ---------- */

function weekOptionNote(schedule, weekStart) {
  const dates = DAYS.map((day) => addDays(weekStart, day - 1));
  const notes = [];
  if (dates.some((d) => findHolidayForDate(schedule.semester, d))) notes.push('có nghỉ lễ');
  if (schedule.items.length > 0 && dates.every((d) => getEffectiveEntriesForDate(schedule, d).length === 0)) {
    notes.push('không có lịch');
  }
  return notes.length > 0 ? ` · ${notes.join(', ')}` : '';
}

function weekNavHtml(schedule, weekStart) {
  const { semester } = schedule;
  const week1 = semesterStart(semester);
  let select = '';
  if (week1) {
    const current = getSemesterWeekNumber(semester, weekStart);
    const isOutside = current < 1 || current > semester.totalWeeks;
    const options = Array.from({ length: semester.totalWeeks }, (_, i) => {
      const start = addDays(week1, i * 7);
      return `<option value="${start}" ${i + 1 === current ? 'selected' : ''}>Tuần ${i + 1} (${formatWeekRange(start, false)})${weekOptionNote(schedule, start)}</option>`;
    });
    select = `
      <select class="select sched-week-select" data-action="jump-week" aria-label="Chuyển đến tuần">
        ${isOutside ? '<option value="" selected disabled>Chọn tuần…</option>' : ''}
        ${options.join('')}
      </select>`;
  }
  return `
    <div class="sched-week-buttons">
      <button type="button" class="btn btn-sm btn-icon" data-action="prev-week" title="Tuần trước" aria-label="Tuần trước">‹</button>
      <button type="button" class="btn btn-sm" data-action="this-week">Tuần này</button>
      <button type="button" class="btn btn-sm btn-icon" data-action="next-week" title="Tuần sau" aria-label="Tuần sau">›</button>
    </div>
    ${select}
    <strong class="sched-week-label tabular-nums" aria-live="polite">${escapeHtml(weekLabel(semester, weekStart))}</strong>`;
}

function semesterNoticeHtml(semester) {
  const name = semester.name.replace(/^học kỳ\s*/i, '');
  return `
    <span>Học kỳ ${name ? `${escapeHtml(name)} ` : ''}bắt đầu từ Tuần 1 (${formatFullDate(semesterStart(semester))}).</span>
    <button type="button" class="btn btn-sm" data-action="first-week">Xem Tuần 1 →</button>`;
}

function isWeekEmpty(schedule, weekStart) {
  return DAYS.every((day) => getEffectiveEntriesForDate(schedule, addDays(weekStart, day - 1)).length === 0);
}

function emptyWeekHtml(nearest) {
  if (!nearest) return '<span>Tuần đang xem không có buổi nào, và không có buổi nào khác trong vòng một năm.</span>';
  const { dateStr, entry: { item } } = nearest;
  return `
    <span>Tuần đang xem không có buổi nào. Buổi gần nhất: <strong>${escapeHtml(courseTitle(item))}</strong>, ${formatViDate(dateStr)}, ${item.startTime}–${item.endTime}.</span>
    <button type="button" class="btn btn-sm" data-action="goto-week" data-week="${getWeekStartStr(dateStr)}">Đến tuần đó</button>`;
}

/* ---------- Courses and exams ---------- */

function courseKey({ courseCode, subject }) {
  return (courseCode || subject).toLowerCase();
}

/** Classes of one course together; its credits count once, whatever the number of class rows. */
function groupCourses(items) {
  const courses = new Map();
  const sorted = [...items].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime));
  for (const item of sorted) {
    const key = courseKey(item);
    if (!courses.has(key)) {
      courses.set(key, { courseCode: item.courseCode, subject: item.subject, color: item.color, credits: null, items: [] });
    }
    const course = courses.get(key);
    course.credits ??= item.credits;
    course.items.push(item);
  }
  return [...courses.values()];
}

function isOver(dateStr, endTime, now) {
  const today = toDateStr(now);
  return dateStr < today || (dateStr === today && endTime <= toTimeStr(now));
}

function weekStripHtml(course, semester, now) {
  const week1 = semesterStart(semester);
  const currentWeek = getSemesterWeekNumber(semester, now);
  const weekCount = Math.max(semester.totalWeeks, ...course.items.flatMap((it) => it.weeks || []));
  const cells = [];
  let total = 0;
  let done = 0;

  for (let week = 1; week <= weekCount; week++) {
    let hasClass = false;
    for (const item of course.items) {
      if (!week1) {
        hasClass ||= !item.weeks || item.weeks.includes(week);
        continue;
      }
      const dateStr = addDays(week1, (week - 1) * 7 + item.dayOfWeek - 1);
      if (!isScheduleItemActiveOnDate(item, semester, dateStr)) continue;
      hasClass = true;
      total++;
      if (isOver(dateStr, item.endTime, now)) done++;
    }
    const range = week1 ? ` (${formatWeekRange(addDays(week1, (week - 1) * 7), false)})` : '';
    const classes = ['sched-week-cell', hasClass && 'has-class', week === currentWeek && 'is-now'].filter(Boolean).join(' ');
    cells.push(`<li class="${classes}" title="Tuần ${week}${range}: ${hasClass ? 'có buổi học' : 'không học'}">${week}</li>`);
  }

  const progress = week1 ? `Đã qua ${done}/${total} buổi` : 'Đặt ngày bắt đầu học kỳ để xem tiến độ.';
  return `
    <ol class="sched-week-strip tabular-nums" aria-label="Các tuần học">${cells.join('')}</ol>
    <div class="sched-progress tabular-nums">${progress}</div>`;
}

function rowActionsHtml(item, name) {
  return `
    <div class="sched-row-actions">
      ${bellButton(item, name)}
      ${iconButton('edit', ICONS.edit, 'Sửa', name)}
      ${iconButton('delete', ICONS.trash, 'Xóa', name, 'is-delete')}
    </div>`;
}

function timeText(item) {
  const times = `${item.startTime}–${item.endTime}`;
  const periods = periodLabel(item);
  return periods ? `${periods} (${times})` : times;
}

function sessionRowHtml(item) {
  const type = item.classType === 'other' ? 'Khác' : item.classType;
  const details = [
    DAY_LABELS[item.dayOfWeek],
    timeText(item),
    item.room && `Phòng ${escapeHtml(item.room)}`,
    formatWeeksCompact(item.weeks),
  ].filter(Boolean).join(' · ');
  return `
    <li class="sched-row ${item.active ? '' : 'is-muted'}" data-entry="class" data-id="${escapeHtml(item.id)}">
      <div class="sched-badges">
        <span class="badge ${item.classType === 'LT' ? 'badge-neutral' : 'badge-primary'}">${type}</span>
        ${campusBadge(item.campus)}
        ${item.group ? `<span class="badge badge-neutral" title="Nhóm">${escapeHtml(item.group)}</span>` : ''}
      </div>
      <div class="sched-row-text tabular-nums">${details}${item.note ? `<div class="sched-row-note">${escapeHtml(item.note)}</div>` : ''}</div>
      ${rowActionsHtml(item, escapeHtml(`${courseTitle(item)}, ${DAY_LABELS[item.dayOfWeek]}`))}
    </li>`;
}

function eventRowHtml(event, now) {
  const details = [
    formatViDate(event.date),
    timeText(event),
    event.room && `Phòng ${escapeHtml(event.room)}`,
    event.active ? formatRemind(event) : 'Đang tắt nhắc',
  ].filter(Boolean).join(' · ');
  const classes = ['sched-row', !event.active && 'is-muted', isOver(event.date, event.endTime, now) && 'is-past']
    .filter(Boolean)
    .join(' ');
  const title = escapeHtml(courseTitle(event));
  return `
    <li class="${classes}" data-entry="event" data-id="${escapeHtml(event.id)}">
      <div class="sched-badges">${kindBadge(event.kind)}${campusBadge(event.campus)}</div>
      <div class="sched-row-text tabular-nums">
        <strong>${title}</strong>
        <div>${details}</div>
        ${event.note ? `<div class="sched-row-note">${escapeHtml(event.note)}</div>` : ''}
      </div>
      ${rowActionsHtml(event, title)}
    </li>`;
}

function semesterWeekText(semester, now) {
  const week = getSemesterWeekNumber(semester, now);
  if (week === null) return 'Chưa đặt';
  if (week < 1) return 'Chưa bắt đầu';
  return week > semester.totalWeeks ? 'Đã kết thúc' : `${week}/${semester.totalWeeks}`;
}

function coursesHtml(schedule, now) {
  const { semester } = schedule;
  const courses = groupCourses(schedule.items);
  const events = [...schedule.events].sort(
    (a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime)
  );
  const credits = courses.reduce((sum, c) => sum + (c.credits || 0), 0);
  const upcoming = events.filter((ev) => ev.kind !== 'other' && !isOver(ev.date, ev.endTime, now)).length;
  const stats = [
    ['Tổng số môn', courses.length],
    ['Tổng tín chỉ', String(Math.round(credits * 10) / 10).replace('.', ',')],
    ['Tuần hiện tại', semesterWeekText(semester, now)],
    ['Thi & học bù sắp tới', upcoming],
  ];

  const courseCards = courses.map((course) => `
    <article class="card sched-course" style="--accent:${escapeHtml(course.color)}">
      <div class="sched-course-head">
        <h3>${escapeHtml(courseTitle(course))}</h3>
        ${course.credits === null ? '' : `<span class="badge badge-neutral">${String(course.credits).replace('.', ',')} tín chỉ</span>`}
      </div>
      ${weekStripHtml(course, semester, now)}
      <ul class="sched-rows">${course.items.map(sessionRowHtml).join('')}</ul>
    </article>`);

  return `
    <dl class="sched-stats">
      ${stats.map(([label, value]) => `<div class="card"><dt>${label}</dt><dd class="tabular-nums">${value}</dd></div>`).join('')}
    </dl>
    <section class="sched-section">
      <div class="sched-section-head"><h2>Môn học</h2></div>
      ${courseCards.join('') || '<p class="sched-hint">Chưa có môn học nào.</p>'}
    </section>
    <section class="sched-section">
      <div class="sched-section-head">
        <h2>Lịch thi &amp; Học bù</h2>
        <button type="button" class="btn btn-sm" data-action="add-event">+ Thêm lịch thi / học bù</button>
      </div>
      ${events.length > 0
    ? `<ul class="card sched-rows">${events.map((ev) => eventRowHtml(ev, now)).join('')}</ul>`
    : '<p class="sched-hint">Chưa có lịch thi hay buổi học bù nào.</p>'}
    </section>`;
}

function statusText(status) {
  const { currentClass, nextClass, diffMs, todayItems } = status;
  const name = (it) => (it.room ? `${it.subject} (${it.room})` : it.subject);
  const bits = [];
  if (currentClass) bits.push(`Đang diễn ra: ${name(currentClass)}, đến ${currentClass.endTime}`);
  if (nextClass) {
    const left = formatCountdown(Math.ceil(diffMs / 60000) * 60000);
    bits.push(`Sắp tới: ${name(nextClass)}, còn ${left}`);
  }
  if (bits.length > 0) return bits.join(' · ');
  if (todayItems.length === 0) return 'Hôm nay không có lịch học.';
  return todayItems.some((it) => it.active)
    ? 'Đã hết lịch học hôm nay.'
    : 'Các môn hôm nay đều đang tắt nhắc.';
}

/* ---------- Form parts shared by the class and event dialogs ---------- */

function optionsHtml(options, selected) {
  return options
    .map(([value, label]) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`)
    .join('');
}

function timingFieldsHtml(entry, table, mode) {
  const hasRow = (period) => table.some((p) => p.period === period);
  const byPeriod = entry ? hasRow(entry.startPeriod) && hasRow(entry.endPeriod) : mode === 'periods';
  const startPeriod = byPeriod && entry ? entry.startPeriod : table[0].period;
  const endPeriod = byPeriod && entry ? entry.endPeriod : table[Math.min(1, table.length - 1)].period;
  const periodOptions = table.map((p) => [p.period, `Tiết ${p.period} (${p.start}–${p.end})`]);
  return `
    <fieldset class="sched-fieldset">
      <legend class="form-label">Xếp lịch</legend>
      <label class="sched-choice"><input type="radio" name="timing" value="periods" ${byPeriod ? 'checked' : ''} /> Theo tiết</label>
      <label class="sched-choice"><input type="radio" name="timing" value="time" ${byPeriod ? '' : 'checked'} /> Khung giờ tự do</label>
    </fieldset>
    <div class="form-row" data-part="periods">
      <div class="form-group">
        <label class="form-label" for="sched-start-period">Từ tiết</label>
        <select class="select" id="sched-start-period" name="startPeriod">${optionsHtml(periodOptions, startPeriod)}</select>
      </div>
      <div class="form-group">
        <label class="form-label" for="sched-end-period">Đến tiết</label>
        <select class="select" id="sched-end-period" name="endPeriod">${optionsHtml(periodOptions, endPeriod)}</select>
      </div>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label" for="sched-start-time">Giờ bắt đầu</label>
        <input class="input" type="time" id="sched-start-time" name="startTime" value="${entry?.startTime || table[0].start}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="sched-end-time">Giờ kết thúc</label>
        <input class="input" type="time" id="sched-end-time" name="endTime" value="${entry?.endTime || table[0].end}" />
      </div>
    </div>`;
}

function syncTiming(form, table, ev) {
  const f = form.elements;
  const usePeriods = f.timing.value === 'periods';
  form.querySelector('[data-part="periods"]').hidden = !usePeriods;
  f.startTime.disabled = usePeriods;
  f.endTime.disabled = usePeriods;
  if (!usePeriods) return;
  if (Number(f.endPeriod.value) < Number(f.startPeriod.value)) {
    if (ev?.target === f.endPeriod) f.startPeriod.value = f.endPeriod.value;
    else f.endPeriod.value = f.startPeriod.value;
  }
  const times = resolveTimesFromPeriods(table, f.startPeriod.value, f.endPeriod.value);
  if (times) {
    f.startTime.value = times.startTime;
    f.endTime.value = times.endTime;
  }
}

function subjectFieldsHtml(entry) {
  return `
    <div class="sched-code-row">
      <div class="form-group">
        <label class="form-label" for="sched-code">Mã môn</label>
        <input class="input" id="sched-code" name="courseCode" maxlength="20" autocomplete="off" placeholder="MT1005" value="${escapeHtml(entry?.courseCode)}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="sched-subject">Tên môn học</label>
        <input class="input" id="sched-subject" name="subject" maxlength="120" autocomplete="off" value="${escapeHtml(entry?.subject)}" />
      </div>
    </div>`;
}

function placeFieldsHtml(entry) {
  const campuses = [['', 'Không rõ'], ['1', CAMPUS_NAMES[1]], ['2', CAMPUS_NAMES[2]]];
  return `
    <div class="form-row">
      <div class="form-group">
        <label class="form-label" for="sched-room">Phòng</label>
        <input class="input" id="sched-room" name="room" maxlength="60" autocomplete="off" value="${escapeHtml(entry?.room)}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="sched-campus">Cơ sở</label>
        <select class="select" id="sched-campus" name="campus">${optionsHtml(campuses, entry?.campus || '')}</select>
      </div>
    </div>`;
}

function activeFieldHtml(entry) {
  return `
      <label class="sched-choice sched-active">
        <input type="checkbox" name="active" ${entry?.active === false ? '' : 'checked'} /> Bật nhắc
      </label>`;
}

function classRemindFieldsHtml(item, value) {
  return `
    <div class="form-row">
      <div class="form-group">
        <label class="form-label" for="sched-remind">Nhắc trước (phút)</label>
        <input class="input" type="number" id="sched-remind" name="remindBeforeMin" min="0" max="${MAX_REMIND_MIN}" step="1" value="${value}" />
      </div>
      ${activeFieldHtml(item)}
    </div>`;
}

function eventRemindFieldsHtml(event) {
  return `
    <div class="form-group">
      <div class="form-label">Nhắc trước (chọn được nhiều lần)</div>
      ${remindChoicesHtml(event ? getRemindOffsets(event) : DEFAULT_EVENT_REMIND_OFFSETS)}
      ${activeFieldHtml(event)}
    </div>`;
}

function readClassRemind(form) {
  const remindText = form.elements.remindBeforeMin.value.trim();
  const remindBeforeMin = Number(remindText);
  if (!remindText || !Number.isInteger(remindBeforeMin) || remindBeforeMin < 0 || remindBeforeMin > MAX_REMIND_MIN) {
    throw new Error(`Số phút nhắc trước phải là số nguyên từ 0 đến ${MAX_REMIND_MIN}.`);
  }
  return { remindBeforeMin };
}

function readEventRemind(form) {
  const remind = readRemindFields(form);
  if (remind.remindOffsets.length === 0 && form.elements.active.checked) {
    throw new Error('Vui lòng chọn ít nhất một lần nhắc, hoặc bỏ chọn "Bật nhắc".');
  }
  return remind;
}

function noteFieldHtml(entry) {
  return `
    <div class="form-group">
      <label class="form-label" for="sched-note">Ghi chú</label>
      <textarea class="textarea" id="sched-note" name="note" maxlength="500">${escapeHtml(entry?.note)}</textarea>
    </div>`;
}

function colorFieldHtml(color) {
  const colors = SCHEDULE_COLORS.includes(color) ? SCHEDULE_COLORS : [color, ...SCHEDULE_COLORS];
  const swatches = colors.map((c, i) => `
      <label class="sched-swatch" style="--accent:${escapeHtml(c)}">
        <input type="radio" name="color" value="${escapeHtml(c)}" aria-label="Màu ${i + 1}" ${c === color ? 'checked' : ''} /><span></span>
      </label>`);
  return `
    <fieldset class="sched-fieldset">
      <legend class="form-label">Màu</legend>
      ${swatches.join('')}
    </fieldset>`;
}

/** Fields present in both dialogs. Throws when one is invalid. */
function readCommonFields(form, readRemind) {
  const f = form.elements;
  const usePeriods = f.timing.value === 'periods';
  const subject = f.subject.value.trim();
  if (!subject) {
    f.subject.focus();
    throw new Error('Vui lòng nhập tên môn học.');
  }
  const remind = readRemind(form);
  return {
    subject,
    courseCode: f.courseCode.value.trim(),
    startPeriod: usePeriods ? Number(f.startPeriod.value) : null,
    endPeriod: usePeriods ? Number(f.endPeriod.value) : null,
    startTime: f.startTime.value,
    endTime: f.endTime.value,
    room: f.room.value,
    campus: f.campus.value,
    note: f.note.value,
    ...remind,
    color: f.color.value,
    active: f.active.checked,
  };
}

function mondayHint(dateStr) {
  if (!isValidDateStr(dateStr)) return '';
  return `Tuần 1 bắt đầu từ ${formatViDate(getWeekStartStr(dateStr))}.`;
}

function importPreviewHtml(result, { hasWeek1 }) {
  if (!result) return '<p class="sched-hint">Phần xem trước sẽ hiện ở đây.</p>';
  const { items, events, warnings } = result;
  const lines = [
    ...items.map((it) => `${DAY_LABELS[it.dayOfWeek]}, ${timeText(it)}: ${courseTitle(it)}${it.room ? `, ${it.room}` : ''} (${formatWeeksCompact(it.weeks)})`),
    ...events.map((ev) => `${formatViDate(ev.date)}, ${timeText(ev)}: ${courseTitle(ev)}${ev.room ? `, ${ev.room}` : ''}`),
  ];
  const listHtml = (list, className) => {
    if (list.length === 0) return '';
    const hidden = list.length - PREVIEW_ROWS;
    return `
      <ul class="${className}">
        ${list.slice(0, PREVIEW_ROWS).map((line) => `<li>${escapeHtml(line)}</li>`).join('')}
        ${hidden > 0 ? `<li>… và ${hidden} dòng khác</li>` : ''}
      </ul>`;
  };
  const notes = [...warnings];
  if (!hasWeek1 && items.some((it) => it.weeks)) {
    notes.unshift('Có môn học theo tuần riêng: vui lòng chọn ngày Thứ Hai Tuần 1 trước khi nhập.');
  }
  return `
    <strong>${groupCourses(items).length} môn · ${items.length} buổi học · ${events.length} sự kiện</strong>
    ${listHtml(lines, 'sched-preview-list tabular-nums')}
    ${listHtml(notes, 'sched-preview-list sched-form-warning')}`;
}

/* ---------- Mount ---------- */

export async function mount(container, ctx = {}) {
  const toast = (message, type) => ctx.showToast?.(message, type);
  let schedule = await getSchedule();
  let disposed = false;
  let refreshSeq = 0;
  let renderedKey = '';
  let shownGrid = ''; // week, mode and day the grid was last scrolled for
  let closeModal = null;
  let canClose = null;
  let view = 'grid';
  let currentWeekStart = getWeekStartStr();
  let viewedWeekStart = currentWeekStart;

  container.innerHTML = `
    <header class="page-header sched-header">
      <div>
        <h1 class="page-title">Lịch học</h1>
        <p class="page-subtitle" data-role="status"></p>
      </div>
      <div class="sched-toolbar">
        <button type="button" class="btn" data-action="import">Nhập TKB</button>
        <button type="button" class="btn" data-action="semester">Học kỳ &amp; Ngày nghỉ</button>
        <button type="button" class="btn" data-action="period-table">Bảng giờ tiết</button>
        <button type="button" class="btn" data-action="add-event">+ Thi / Học bù</button>
        <button type="button" class="btn btn-primary" data-action="add" title="Ctrl+N">+ Thêm môn học</button>
      </div>
    </header>
    <div class="sched-toolbar sched-subbar">
      <div class="pill-group" role="group" aria-label="Kiểu xem">
        <button type="button" class="pill-btn" data-view="grid">Lưới tuần</button>
        <button type="button" class="pill-btn" data-view="courses">Môn học &amp; Lịch thi <span class="sched-count tabular-nums" data-role="counts"></span></button>
      </div>
      <div class="pill-group" role="group" aria-label="Chế độ hiển thị" data-role="modes">
        <button type="button" class="pill-btn" data-mode="periods">Theo tiết</button>
        <button type="button" class="pill-btn" data-mode="time">Theo giờ</button>
      </div>
    </div>
    <div class="empty-state sched-empty" data-role="empty" hidden>
      <div class="empty-state-title">Chưa có môn học nào</div>
      <div>Nhập từ MyBK, tệp .ics hoặc tự thêm từng môn.</div>
      <div class="sched-empty-actions">
        <button type="button" class="btn btn-primary" data-action="import">Nhập từ MyBK / .ics</button>
        <button type="button" class="btn" data-action="add" title="Ctrl+N">+ Thêm môn học</button>
      </div>
    </div>
    <div data-role="grid-view">
      <div class="sched-notice" data-role="notice" hidden></div>
      <div class="sched-week-nav">
        <div class="sched-week-nav-main" data-role="week-nav"></div>
        <label class="sched-goto-date"><span>Đến ngày</span><input class="input" type="date" data-action="goto-date" value="${viewedWeekStart}" /></label>
      </div>
      <div class="sched-notice" data-role="empty-week" role="status" hidden></div>
      <div class="sched-scroll" data-role="grid"></div>
    </div>
    <div data-role="courses" hidden></div>
    <div data-role="modal"></div>`;

  const role = (name) => container.querySelector(`[data-role="${name}"]`);
  const statusEl = role('status');
  const countsEl = role('counts');
  const modesEl = role('modes');
  const emptyEl = role('empty');
  const gridViewEl = role('grid-view');
  const noticeEl = role('notice');
  const weekNavEl = role('week-nav');
  const gotoDateEl = container.querySelector('[data-action="goto-date"]');
  const emptyWeekEl = role('empty-week');
  const gridEl = role('grid');
  const coursesEl = role('courses');
  const modalRoot = role('modal');

  function syncPills(attr, value) {
    for (const btn of container.querySelectorAll(`[data-${attr}].pill-btn`)) {
      const on = btn.dataset[attr] === value;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }

  /** Rebuilding the page drops focus; returns a function that puts it on the same control again. */
  function rememberFocus() {
    const el = document.activeElement;
    const action = el?.dataset?.action;
    if (!action || !container.contains(el) || modalRoot.contains(el)) return () => {};
    const { id, date } = el.closest('[data-entry]')?.dataset || {};
    return () => {
      if (el.isConnected) return;
      const scope = id
        ? [...container.querySelectorAll('[data-entry]')].find((row) => row.dataset.id === id && row.dataset.date === date)
        : container;
      scope?.querySelector(`[data-action="${action}"]`)?.focus({ preventScroll: true });
    };
  }

  /** Brings today's column into view; a week without today starts at the left edge. */
  function scrollToToday() {
    gridEl.scrollLeft = 0;
    const todayEl = gridEl.querySelector('.sched-day-head.is-today');
    if (!todayEl) return;
    const cornerEl = gridEl.querySelector('.sched-corner');
    const left = todayEl.offsetLeft - cornerEl.offsetLeft;
    const right = left + todayEl.offsetWidth + 1; // 1px spare: sizes are rounded on scaled screens
    // The sticky time axis covers the left side; a day too wide to fit shows its start
    gridEl.scrollLeft = Math.min(right - gridEl.clientWidth, left - cornerEl.offsetWidth);
  }

  function render(force = true) {
    const now = new Date();
    const todayStr = toDateStr(now);
    const status = getTodayScheduleStatus(schedule, now);
    statusEl.textContent = statusText(status);

    // The timer only rebuilds the page when the highlighted day or class changes.
    const key = [todayStr, status.currentClass?.id, status.nextClass?.id].join('|');
    if (!force && key === renderedKey) return;
    renderedKey = key;

    // Someone looking at the current week keeps seeing it when a new week begins
    const newWeekStart = getWeekStartStr(now);
    if (viewedWeekStart === currentWeekStart) viewedWeekStart = newWeekStart;
    currentWeekStart = newWeekStart;

    const restoreFocus = rememberFocus();
    const isGrid = view === 'grid';
    const isEmpty = schedule.items.length === 0 && schedule.events.length === 0;
    syncPills('view', view);
    syncPills('mode', schedule.mode);
    countsEl.textContent = `(${groupCourses(schedule.items).length} môn · ${schedule.events.length} lịch)`;
    modesEl.hidden = !isGrid;
    emptyEl.hidden = !isEmpty;
    gridViewEl.hidden = !isGrid;
    coursesEl.hidden = isGrid || isEmpty;

    if (isGrid) {
      const week1 = semesterStart(schedule.semester);
      const showEmptyWeek = !isEmpty && isWeekEmpty(schedule, viewedWeekStart);
      const nearest = showEmptyWeek ? findNearestSession(schedule, viewedWeekStart) : null;
      emptyWeekEl.hidden = !showEmptyWeek;
      emptyWeekEl.innerHTML = showEmptyWeek ? emptyWeekHtml(nearest) : '';
      // One banner is enough: the nearest session is a better target than Week 1
      noticeEl.hidden = !week1 || viewedWeekStart >= week1 || nearest !== null;
      noticeEl.innerHTML = noticeEl.hidden ? '' : semesterNoticeHtml(schedule.semester);
      weekNavEl.innerHTML = weekNavHtml(schedule, viewedWeekStart);
      // Chromium fires `change` for every typed digit; writing the value back would interrupt the typing
      if (document.activeElement !== gotoDateEl) gotoDateEl.value = viewedWeekStart;
      gridEl.innerHTML = gridHtml(schedule, status, todayStr, viewedWeekStart);
      coursesEl.innerHTML = '';
      // Any other re-render (timer, changed data) keeps the user's own scroll position
      const nextGrid = `${viewedWeekStart}|${schedule.mode}|${todayStr}`;
      if (nextGrid !== shownGrid) scrollToToday();
      shownGrid = nextGrid;
    } else {
      shownGrid = '';
      coursesEl.innerHTML = isEmpty ? '' : coursesHtml(schedule, now);
    }
    restoreFocus();
  }

  async function refresh() {
    const seq = ++refreshSeq;
    const next = await getSchedule();
    if (disposed || seq !== refreshSeq) return;
    schedule = next;
    render();
  }

  async function run(task, successMessage) {
    try {
      const result = await task();
      if (disposed) return;
      await refresh();
      if (successMessage) toast(successMessage, 'success');
      return result;
    } catch (err) {
      if (!disposed) toast(err?.message || 'Có lỗi xảy ra.', 'error');
    }
  }

  function goToWeek(weekStart) {
    viewedWeekStart = weekStart;
    render();
  }

  /** Shows this week, or Week 1 while the semester has not started. The caller re-renders. */
  function showSemester(week1Monday) {
    const week1 = getWeekStartStr(week1Monday);
    const thisWeek = getWeekStartStr();
    viewedWeekStart = thisWeek < week1 ? week1 : thisWeek;
    view = 'grid';
    shownGrid = '';
  }

  /* ---------- Modals ---------- */

  // onSubmit may throw to show an inline error and keep the modal open. `submit(task)` runs another
  // action of the dialog the same way.
  function openModal({
    title, body, submitLabel, submitClass = 'btn-primary', closeLabel = 'Hủy', extraFooter = '', isWide = false,
    onSubmit,
  }) {
    closeModal?.();
    const opener = document.activeElement;
    modalRoot.innerHTML = `
      <div class="modal-backdrop">
        <form class="modal-dialog ${isWide ? 'is-wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="sched-modal-title" novalidate>
          <div class="modal-header">
            <h2 class="modal-title" id="sched-modal-title">${escapeHtml(title)}</h2>
            <button type="button" class="btn btn-ghost btn-icon" data-modal-close aria-label="Đóng">${ICONS.close}</button>
          </div>
          ${body}
          <div class="sched-form-error" role="alert" hidden></div>
          <div class="modal-footer">
            ${extraFooter}
            <button type="button" class="btn" data-modal-close>${escapeHtml(closeLabel)}</button>
            <button type="submit" class="btn ${submitClass}">${escapeHtml(submitLabel)}</button>
          </div>
        </form>
      </div>`;
    const backdrop = modalRoot.querySelector('.modal-backdrop');
    const form = backdrop.querySelector('form');
    const errorEl = form.querySelector('.sched-form-error');
    const submitBtn = form.querySelector('[type="submit"]');
    // Only after the caller has filled in the fields that depend on each other
    canClose = () => true;
    queueMicrotask(() => {
      canClose = createCloseGuard(() => readFields(form), toast);
    });

    const close = () => {
      document.removeEventListener('keydown', onKeydown);
      if (closeModal === close) closeModal = null;
      backdrop.remove();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    function onKeydown(ev) {
      if (ev.key === 'Escape' && !ev.repeat && canClose({ byEscape: true })) close();
    }
    document.addEventListener('keydown', onKeydown);
    closeModal = close;

    async function submit(task) {
      if (submitBtn.disabled) return;
      submitBtn.disabled = true;
      errorEl.hidden = true;
      try {
        const message = await task();
        close();
        if (disposed) return;
        await refresh();
        toast(message, 'success');
      } catch (err) {
        errorEl.textContent = err?.message || 'Không thể lưu. Vui lòng thử lại.';
        errorEl.hidden = false;
        errorEl.scrollIntoView({ block: 'nearest' });
        submitBtn.disabled = false;
      }
    }

    // mousedown rather than click: a text selection dragged out of the dialog must not close it
    backdrop.addEventListener('mousedown', (ev) => {
      if (ev.target === backdrop && canClose()) close();
    });
    form.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-modal-close]')) close();
    });
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void submit(onSubmit);
    });
    return { form, submit };
  }

  /** Actions for one class on one date. */
  function openSessionModal({ item, dateStr, skipped }) {
    const details = [
      ['Thời gian', timeText(item)],
      ['Phòng', [item.room, CAMPUS_NAMES[item.campus]].filter(Boolean).join(', ')],
      ['Loại', item.classType === 'other' ? 'Khác' : item.classType],
      ['Nhóm', item.group],
      ['Tuần học', formatWeeksCompact(item.weeks)],
      ['Nhắc', item.active ? formatRemind(item) : 'Đang tắt nhắc'],
      ['Ghi chú', item.note],
    ].filter(([, value]) => value);

    const { form, submit } = openModal({
      title: courseTitle(item),
      submitLabel: skipped ? 'Học lại buổi này' : 'Nghỉ buổi này',
      closeLabel: 'Đóng',
      extraFooter: `
        <div class="sched-footer-start sched-session-actions">
          <button type="button" class="btn" data-session="edit">Sửa môn</button>
          <button type="button" class="btn" data-session="toggle">${item.active ? 'Tắt nhắc' : 'Bật nhắc'}</button>
          <button type="button" class="btn btn-ghost sched-text-danger" data-session="delete">Xóa môn</button>
        </div>`,
      body: `
        <p class="sched-session-date tabular-nums">
          <strong>${formatViDate(dateStr)}</strong>
          ${skipped ? '<span class="badge badge-neutral">Đã báo nghỉ buổi này</span>' : ''}
        </p>
        <dl class="sched-session tabular-nums">
          ${details.map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`).join('')}
        </dl>
        <p class="sched-hint">${skipped ? 'Học lại' : 'Nghỉ'} buổi này không ảnh hưởng đến các tuần khác.</p>`,
      onSubmit: async () => {
        await toggleSkipDate(item.id, dateStr);
        return skipMessage(skipped, dateStr);
      },
    });
    form.addEventListener('click', (ev) => {
      const action = ev.target.closest('[data-session]')?.dataset.session;
      if (action === 'edit') void openClassModal(item);
      else if (action === 'delete') openDeleteModal('class', item);
      else if (action === 'toggle') {
        void submit(async () => {
          await toggleItemActive(item.id);
          return item.active ? 'Đã tắt nhắc.' : 'Đã bật nhắc.';
        });
      }
    });
    form.querySelector('.modal-footer [data-modal-close]').focus();
  }

  async function openClassModal(item = null) {
    const settings = await getKey(STORAGE_KEYS.SETTINGS);
    if (disposed) return;

    const { periodTable: table, semester } = schedule;
    const remind = item ? item.remindBeforeMin : clamp(settings.defaultRemindBeforeMin, 0, MAX_REMIND_MIN);
    const color = item?.color || SCHEDULE_COLORS[schedule.items.length % SCHEDULE_COLORS.length];
    const day = item?.dayOfWeek || getIsoWeekday(new Date());
    const typeOptions = SCHEDULE_CLASS_TYPES.map((type) => [type, type === 'other' ? 'Khác' : type]);
    const isCustomWeeks = Boolean(item?.weeks);
    const pillCount = Math.max(semester.totalWeeks, ...(item?.weeks || []));
    const weekPills = Array.from({ length: pillCount }, (_, i) => (
      `<button type="button" class="sched-week-pill" data-week-pill="${i + 1}" aria-label="Tuần ${i + 1}" aria-pressed="false">${i + 1}</button>`
    ));

    const { form } = openModal({
      title: item ? 'Sửa môn học' : 'Thêm môn học',
      submitLabel: item ? 'Lưu thay đổi' : 'Thêm môn học',
      body: `
        ${subjectFieldsHtml(item)}
        <div class="sched-form-row-4">
          <div class="form-group">
            <label class="form-label" for="sched-day">Thứ</label>
            <select class="select" id="sched-day" name="dayOfWeek">${optionsHtml(DAYS.map((d) => [d, DAY_LABELS[d]]), day)}</select>
          </div>
          <div class="form-group">
            <label class="form-label" for="sched-type">Loại</label>
            <select class="select" id="sched-type" name="classType">${optionsHtml(typeOptions, item?.classType || 'LT')}</select>
          </div>
          <div class="form-group">
            <label class="form-label" for="sched-group">Nhóm</label>
            <input class="input" id="sched-group" name="group" maxlength="20" autocomplete="off" placeholder="L01" value="${escapeHtml(item?.group)}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="sched-credits">Tín chỉ</label>
            <input class="input" type="number" id="sched-credits" name="credits" min="0" max="${MAX_CREDITS}" step="0.5" value="${item?.credits ?? ''}" />
          </div>
        </div>
        ${placeFieldsHtml(item)}
        ${timingFieldsHtml(item, table, schedule.mode)}
        <fieldset class="sched-fieldset">
          <legend class="form-label">Tuần học</legend>
          <label class="sched-choice"><input type="radio" name="weeksScope" value="all" ${isCustomWeeks ? '' : 'checked'} /> Mọi tuần</label>
          <label class="sched-choice"><input type="radio" name="weeksScope" value="custom" ${isCustomWeeks ? 'checked' : ''} /> Chọn tuần riêng</label>
        </fieldset>
        <div class="form-group" data-part="weeks" hidden>
          <div class="sched-week-pills tabular-nums" role="group" aria-label="Chọn tuần học">${weekPills.join('')}</div>
          <div class="sched-quick">
            <button type="button" class="btn btn-sm" data-weeks="odd">Tuần lẻ</button>
            <button type="button" class="btn btn-sm" data-weeks="even">Tuần chẵn</button>
            <button type="button" class="btn btn-sm" data-weeks="none">Bỏ chọn</button>
            <span class="sched-weeks-preview tabular-nums" id="sched-weeks-preview" role="status"></span>
          </div>
          <input class="input" id="sched-weeks" name="weeks" maxlength="120" autocomplete="off" aria-label="Các tuần học" aria-describedby="sched-weeks-preview" placeholder="1-3, 6-9, 11-18 hoặc chuỗi tuần MyBK" value="${escapeHtml(weeksToInput(item?.weeks))}" />
        </div>
        <div class="form-group" data-part="week1" hidden>
          <label class="form-label" for="sched-class-week1">Ngày bắt đầu học kỳ (Thứ Hai Tuần 1)</label>
          <input class="input" type="date" id="sched-class-week1" name="week1Monday" aria-describedby="sched-class-week1-hint" />
          <span class="sched-hint" id="sched-class-week1-hint" role="status"></span>
        </div>
        <p class="sched-form-warning" data-part="overlap" role="status" hidden></p>
        ${noteFieldHtml(item)}
        ${classRemindFieldsHtml(item, remind)}
        ${colorFieldHtml(color)}`,
      onSubmit: async () => {
        const common = readCommonFields(form, readClassRemind);
        const creditsText = f.credits.value.trim();
        const credits = creditsText ? Number(creditsText) : null;
        if (f.credits.validity.badInput || credits < 0 || credits > MAX_CREDITS) {
          throw new Error(`Số tín chỉ phải từ 0 đến ${MAX_CREDITS}.`);
        }
        const weeks = readWeeks();
        const needsWeek1 = weeks !== null && !semester.week1Monday;
        if (needsWeek1 && !f.week1Monday.value) {
          f.week1Monday.focus();
          throw new Error('Vui lòng chọn ngày bắt đầu học kỳ (Tuần 1) khi môn học có tuần riêng.');
        }
        const payload = {
          ...common,
          dayOfWeek: Number(f.dayOfWeek.value),
          classType: f.classType.value,
          group: f.group.value,
          credits,
          weeks,
          ...(needsWeek1 ? { week1Monday: f.week1Monday.value } : {}),
        };
        const saved = item ? await updateScheduleItem(item.id, payload) : await addScheduleItem(payload);
        viewedWeekStart = findFirstSessionWeekStart(saved, (await getSchedule()).semester);
        view = 'grid';
        return item ? 'Đã cập nhật môn học.' : 'Đã thêm môn học.';
      },
    });

    const f = form.elements;
    const previewEl = form.querySelector('#sched-weeks-preview');
    const overlapEl = form.querySelector('[data-part="overlap"]');
    const pillEls = [...form.querySelectorAll('[data-week-pill]')];

    /** Null only for "Mọi tuần"; throws when specific weeks are wanted but none is chosen. */
    function readWeeks() {
      if (f.weeksScope.value !== 'custom') return null;
      const weeks = parseMyBkWeekString(f.weeks.value, semester.totalWeeks);
      if (!weeks) throw new Error('Chọn ít nhất một tuần.');
      return weeks;
    }

    const syncWeeksAndOverlap = () => {
      let weeks = null;
      let weeksError = '';
      try {
        weeks = readWeeks();
      } catch (err) {
        weeksError = err.message;
      }
      const isCustom = f.weeksScope.value === 'custom';
      form.querySelector('[data-part="weeks"]').hidden = !isCustom;
      form.querySelector('[data-part="week1"]').hidden = !isCustom || Boolean(semester.week1Monday);
      form.querySelector('#sched-class-week1-hint').textContent = mondayHint(f.week1Monday.value)
        || 'Cần ngày này để biết mỗi tuần học rơi vào ngày nào.';
      previewEl.textContent = weeksError || formatWeeksCompact(weeks);
      previewEl.classList.toggle('is-error', Boolean(weeksError));
      for (const pill of pillEls) {
        pill.setAttribute('aria-pressed', String(Boolean(weeks?.includes(Number(pill.dataset.weekPill)))));
      }

      const candidate = {
        dayOfWeek: Number(f.dayOfWeek.value),
        startTime: f.startTime.value,
        endTime: f.endTime.value,
        weeks,
      };
      const isComplete = candidate.startTime && candidate.endTime && !weeksError;
      const clashes = isComplete ? findOverlappingItems(schedule.items, candidate, item?.id) : [];
      const names = clashes.map((it) => {
        const shared = weeks && it.weeks ? `, trùng tuần ${formatWeeksCompact(getSharedWeeks(weeks, it.weeks))}` : '';
        return `${courseTitle(it)} (${it.startTime}–${it.endTime}${shared})`;
      });
      overlapEl.hidden = clashes.length === 0;
      overlapEl.textContent = clashes.length > 0 ? `Trùng giờ với ${names.join('; ')}. Bạn vẫn có thể lưu.` : '';
    };
    const syncForm = (ev) => {
      syncTiming(form, table, ev);
      syncWeeksAndOverlap();
    };
    form.addEventListener('change', syncForm);
    f.weeks.addEventListener('input', syncWeeksAndOverlap);
    form.addEventListener('click', (ev) => {
      const pill = ev.target.closest('[data-week-pill]');
      const quick = ev.target.closest('[data-weeks]')?.dataset.weeks;
      if (!pill && !quick) return;

      let weeks = [];
      if (pill) {
        try {
          weeks = readWeeks();
        } catch {
          // Nothing readable is chosen yet: start from this week
        }
        const week = Number(pill.dataset.weekPill);
        weeks = weeks.includes(week) ? weeks.filter((w) => w !== week) : [...weeks, week];
      } else if (quick !== 'none') {
        const remainder = quick === 'odd' ? 1 : 0;
        weeks = Array.from({ length: semester.totalWeeks }, (_, i) => i + 1).filter((w) => w % 2 === remainder);
      }
      f.weeks.value = weeksToInput(weeks);
      syncWeeksAndOverlap();
    });
    syncForm();
    f.subject.focus();
  }

  function openEventModal(event = null) {
    const { periodTable: table } = schedule;
    const kind = event?.kind || 'exam';
    const defaultDate = viewedWeekStart === currentWeekStart ? toDateStr() : viewedWeekStart;
    const kindOptions = Object.entries(EVENT_KINDS).map(([value, { label }]) => [value, label]);

    const { form } = openModal({
      title: event ? 'Sửa lịch thi / học bù' : 'Thêm lịch thi / học bù',
      submitLabel: event ? 'Lưu thay đổi' : 'Thêm lịch',
      body: `
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="sched-kind">Loại lịch</label>
            <select class="select" id="sched-kind" name="kind">${optionsHtml(kindOptions, kind)}</select>
          </div>
          <div class="form-group">
            <label class="form-label" for="sched-date">Ngày</label>
            <input class="input" type="date" id="sched-date" name="date" value="${event?.date || defaultDate}" />
          </div>
        </div>
        ${subjectFieldsHtml(event)}
        ${placeFieldsHtml(event)}
        ${timingFieldsHtml(event, table, schedule.mode)}
        <p class="sched-form-warning" data-part="overlap" role="status" hidden></p>
        ${eventRemindFieldsHtml(event)}
        ${noteFieldHtml(event)}
        ${colorFieldHtml(event?.color || EVENT_KINDS[kind].color)}`,
      onSubmit: async () => {
        const f = form.elements;
        const payload = {
          ...readCommonFields(form, readEventRemind),
          kind: f.kind.value,
          date: f.date.value,
        };
        const savedEvent = event ? await updateScheduleEvent(event.id, payload) : await addScheduleEvent(payload);
        viewedWeekStart = getWeekStartStr(savedEvent.date);
        view = 'grid';
        return event ? 'Đã cập nhật lịch.' : 'Đã thêm lịch.';
      },
    });

    const f = form.elements;
    const overlapEl = form.querySelector('[data-part="overlap"]');
    const syncForm = (ev) => {
      syncTiming(form, table, ev);
      const candidate = { date: f.date.value, startTime: f.startTime.value, endTime: f.endTime.value };
      const names = findOverlappingEntries(schedule, candidate, event?.id).map(({ entryKind, item }) => {
        const label = entryKind === 'event' ? EVENT_KINDS[item.kind].label : 'Môn học';
        return `${label}: ${courseTitle(item)} (${item.startTime}–${item.endTime})`;
      });
      overlapEl.hidden = names.length === 0;
      overlapEl.textContent = names.length > 0 ? `Trùng giờ với ${names.join('; ')}. Bạn vẫn có thể lưu.` : '';
    };
    let lastKind = kind;
    form.addEventListener('change', (ev) => {
      if (ev.target === f.kind) {
        // The color follows the kind until another one is picked
        if (f.color.value === EVENT_KINDS[lastKind].color) f.color.value = EVENT_KINDS[f.kind.value].color;
        lastKind = f.kind.value;
      }
      syncForm(ev);
    });
    syncForm();
    f.subject.focus();
  }

  function openSemesterModal() {
    const { semester } = schedule;
    const needsWeek1 = schedule.items.some((it) => it.weeks);
    const holidayRowHtml = (holiday = {}) => `
      <div class="sched-holiday-row" data-holiday="${escapeHtml(holiday.id)}">
        <input class="input" data-field="label" maxlength="80" autocomplete="off" aria-label="Tên ngày nghỉ" placeholder="Tên ngày nghỉ" value="${escapeHtml(holiday.label)}" />
        <input class="input" type="date" data-field="startDate" aria-label="Nghỉ từ ngày" value="${holiday.startDate || ''}" />
        <input class="input" type="date" data-field="endDate" aria-label="Nghỉ đến ngày" value="${holiday.endDate || ''}" />
        <button type="button" class="sched-icon-btn is-delete" data-remove-holiday title="Xóa" aria-label="Xóa ngày nghỉ">${ICONS.trash}</button>
      </div>`;

    const { form } = openModal({
      title: 'Học kỳ & Ngày nghỉ',
      submitLabel: 'Lưu học kỳ',
      isWide: true,
      body: `
        <div class="form-group">
          <label class="form-label" for="sched-semester-name">Tên học kỳ</label>
          <input class="input" id="sched-semester-name" name="semesterName" maxlength="60" autocomplete="off" placeholder="HK262 (2026–2027)" value="${escapeHtml(semester.name)}" />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="sched-week1">Ngày Thứ Hai Tuần 1</label>
            <input class="input" type="date" id="sched-week1" name="week1Monday" value="${semester.week1Monday || ''}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="sched-total-weeks">Tổng số tuần</label>
            <input class="input" type="number" id="sched-total-weeks" name="totalWeeks" min="1" max="${MAX_TOTAL_WEEKS}" step="1" value="${semester.totalWeeks}" />
          </div>
        </div>
        <p class="sched-hint" data-part="monday" role="status"></p>
        <div class="form-label">Ngày nghỉ (tên, từ ngày, đến ngày)</div>
        <div class="sched-holidays" data-part="holidays">${semester.holidays.map(holidayRowHtml).join('')}</div>
        <div class="sched-quick">
          <button type="button" class="btn btn-sm" data-add-holiday>+ Thêm ngày nghỉ</button>
          <button type="button" class="btn btn-sm" data-add-vn-holidays>+ Thêm lễ VN HK262 (16/04, 30/04–01/05)</button>
        </div>`,
      onSubmit: async () => {
        const f = form.elements;
        const totalWeeks = Number(f.totalWeeks.value);
        if (!Number.isInteger(totalWeeks) || totalWeeks < 1 || totalWeeks > MAX_TOTAL_WEEKS) {
          throw new Error(`Tổng số tuần phải là số nguyên từ 1 đến ${MAX_TOTAL_WEEKS}.`);
        }
        if (f.week1Monday.validity.badInput) throw new Error('Ngày bắt đầu học kỳ không hợp lệ.');
        if (needsWeek1 && !f.week1Monday.value) {
          f.week1Monday.focus();
          throw new Error('Đang có môn xếp theo tuần riêng nên không thể bỏ trống ngày bắt đầu học kỳ.');
        }
        const holidays = readHolidays().filter((h) => h.label || h.startDate || h.endDate);
        for (const h of holidays) {
          const name = h.label || 'Ngày nghỉ';
          if (!h.startDate) throw new Error(`${name}: vui lòng chọn ngày bắt đầu nghỉ.`);
          if (h.endDate && h.endDate < h.startDate) throw new Error(`${name}: ngày kết thúc phải từ ngày bắt đầu trở đi.`);
        }
        await updateSemester({
          name: f.semesterName.value,
          week1Monday: f.week1Monday.value || null,
          totalWeeks,
          holidays,
        });
        return 'Đã lưu học kỳ và ngày nghỉ.';
      },
    });

    const holidaysEl = form.querySelector('[data-part="holidays"]');
    function readHolidays() {
      return [...holidaysEl.querySelectorAll('[data-holiday]')].map((row) => ({
        id: row.dataset.holiday,
        label: row.querySelector('[data-field="label"]').value.trim(),
        startDate: row.querySelector('[data-field="startDate"]').value,
        endDate: row.querySelector('[data-field="endDate"]').value,
      }));
    }
    const syncMonday = () => {
      form.querySelector('[data-part="monday"]').textContent = mondayHint(form.elements.week1Monday.value)
        || (needsWeek1
          ? 'Bắt buộc chọn ngày này vì đang có môn xếp theo tuần riêng.'
          : 'Chưa đặt ngày bắt đầu: các môn sẽ hiện ở mọi tuần.');
    };
    form.elements.week1Monday.addEventListener('change', syncMonday);
    form.addEventListener('click', (ev) => {
      const removeBtn = ev.target.closest('[data-remove-holiday]');
      if (removeBtn) {
        removeBtn.closest('[data-holiday]').remove();
        form.querySelector('[data-add-holiday]').focus();
      } else if (ev.target.closest('[data-add-holiday]')) {
        holidaysEl.insertAdjacentHTML('beforeend', holidayRowHtml());
        holidaysEl.lastElementChild.querySelector('input').focus();
      } else if (ev.target.closest('[data-add-vn-holidays]')) {
        const existing = new Set(readHolidays().map((h) => h.startDate));
        const missing = DEFAULT_VN_HOLIDAYS_HK262.filter((h) => !existing.has(h.startDate));
        holidaysEl.insertAdjacentHTML('beforeend', missing.map(holidayRowHtml).join(''));
      }
    });
    syncMonday();
    form.elements.semesterName.focus();
  }

  function openImportModal() {
    let result = null; // what the preview shows and the submit button imports
    let icsText = null;
    let autoWeek1 = null; // date filled in from the last .ics file, replaced by the next one

    const { form } = openModal({
      title: 'Nhập thời khóa biểu',
      submitLabel: 'Nhập TKB',
      isWide: true,
      body: `
        <fieldset class="sched-fieldset">
          <legend class="form-label">Nguồn</legend>
          <label class="sched-choice"><input type="radio" name="source" value="text" checked /> Dán từ MyBK</label>
          <label class="sched-choice"><input type="radio" name="source" value="ics" /> Tệp .ics (Google Calendar SV26x)</label>
        </fieldset>
        <div class="form-group" data-part="text">
          <label class="form-label" for="sched-mybk">Nội dung chép từ trang thời khóa biểu MyBK</label>
          <textarea class="textarea sched-paste" id="sched-mybk" name="mybkText" spellcheck="false"></textarea>
        </div>
        <div class="form-group" data-part="ics" hidden>
          <label class="form-label" for="sched-ics">Tệp lịch</label>
          <input class="input" type="file" id="sched-ics" name="icsFile" accept=".ics,text/calendar" />
        </div>
        <label class="sched-choice sched-choice-block">
          <input type="checkbox" name="useHcmutTable" checked /> Áp dụng khung 15 tiết chuẩn ĐH Bách Khoa (06:00–20:30)
        </label>
        <div class="form-group">
          <label class="form-label" for="sched-import-week1">Ngày Thứ Hai Tuần 1 <span data-part="week1-need"></span></label>
          <input class="input" type="date" id="sched-import-week1" name="week1Monday" value="${schedule.semester.week1Monday || ''}" />
          <span class="sched-hint" data-part="monday" role="status"></span>
        </div>
        <fieldset class="sched-fieldset">
          <legend class="form-label">Cách nhập</legend>
          <label class="sched-choice"><input type="radio" name="importMode" value="replace" checked /> Thay thế TKB hiện tại (tự sao lưu trước)</label>
          <label class="sched-choice"><input type="radio" name="importMode" value="merge" /> Gộp thêm vào TKB hiện tại</label>
        </fieldset>
        <div class="sched-preview" data-part="preview" aria-live="polite"></div>`,
      onSubmit: async () => {
        const f = form.elements;
        if (!result || (result.items.length === 0 && result.events.length === 0)) {
          throw new Error('Chưa có buổi học nào để nhập. Hãy dán nội dung MyBK hoặc chọn tệp .ics.');
        }
        const week1Monday = f.week1Monday.value || result.inferredWeek1Monday || null;
        if (result.items.some((it) => it.weeks) && !week1Monday) {
          f.week1Monday.focus();
          throw new Error('Vui lòng chọn ngày bắt đầu học kỳ (Tuần 1) khi nhập môn có tuần riêng.');
        }
        const { itemCount, eventCount, backupFile } = await importSchedulePayload({
          items: result.items,
          events: result.events,
          semester: week1Monday ? { week1Monday } : null,
          periodTable: f.useHcmutTable.checked ? HCMUT_PERIOD_TABLE : null,
          mode: f.importMode.value,
        });
        if (week1Monday) showSemester(week1Monday);
        if (itemCount === 0 && eventCount === 0) return 'TKB đã có đủ các buổi này, không có gì mới.';
        return `Đã nhập ${itemCount} buổi học và ${eventCount} sự kiện.${backupFile ? ' TKB cũ đã được sao lưu.' : ''}`;
      },
    });

    const f = form.elements;
    const part = (name) => form.querySelector(`[data-part="${name}"]`);

    function parse() {
      const isIcs = f.source.value === 'ics';
      const periodTable = f.useHcmutTable.checked ? HCMUT_PERIOD_TABLE : schedule.periodTable;
      part('text').hidden = isIcs;
      part('ics').hidden = !isIcs;
      if (isIcs) {
        result = icsText === null
          ? null
          : parseIcsSchedule(icsText, { periodTable, week1Monday: f.week1Monday.value || null });
      } else {
        result = f.mybkText.value.trim() ? { ...parseMyBkText(f.mybkText.value, periodTable), events: [] } : null;
      }
      const week1Monday = f.week1Monday.value || result?.inferredWeek1Monday;
      const needsWeek1 = Boolean(result?.items.some((it) => it.weeks));
      f.week1Monday.required = needsWeek1;
      part('week1-need').textContent = needsWeek1 ? '(bắt buộc)' : '(không bắt buộc)';
      part('monday').textContent = mondayHint(week1Monday)
        || (needsWeek1 ? 'Cần chọn ngày này vì có môn học theo tuần riêng.' : '');
      part('preview').innerHTML = importPreviewHtml(result, { hasWeek1: Boolean(week1Monday) });
    }

    async function loadIcsFile() {
      const file = f.icsFile.files[0];
      icsText = null;
      parse();
      if (!file) return;
      try {
        const text = await file.text();
        if (!form.isConnected || f.icsFile.files[0] !== file) return;
        icsText = text;
      } catch (err) {
        console.error('[schedule] could not read .ics file:', err);
        if (form.isConnected) toast('Không đọc được tệp .ics này.', 'error');
        return;
      }
      if (autoWeek1 && f.week1Monday.value === autoWeek1) f.week1Monday.value = '';
      parse();
      if (!f.week1Monday.value && result?.inferredWeek1Monday) {
        autoWeek1 = result.inferredWeek1Monday;
        f.week1Monday.value = autoWeek1;
      }
    }

    f.mybkText.addEventListener('input', parse);
    form.addEventListener('change', (ev) => {
      if (ev.target === f.icsFile) void loadIcsFile();
      else if (ev.target !== f.mybkText) parse();
    });
    parse();
    f.mybkText.focus();
  }

  function openPeriodTableModal() {
    const rowsHtml = (table) => table
      .map((p) => `
        <div class="sched-period-row" data-period="${p.period}">
          <span>Tiết ${p.period}</span>
          <input class="input" type="time" data-field="start" aria-label="Tiết ${p.period} bắt đầu" value="${p.start}" />
          <span aria-hidden="true">–</span>
          <input class="input" type="time" data-field="end" aria-label="Tiết ${p.period} kết thúc" value="${p.end}" />
        </div>`)
      .join('');

    const { form } = openModal({
      title: 'Bảng giờ tiết',
      submitLabel: 'Lưu bảng giờ',
      body: `
        <p class="sched-hint">Các buổi xếp theo tiết sẽ tự cập nhật giờ học theo bảng này.</p>
        <div class="sched-quick">
          <button type="button" class="btn btn-sm" data-table="hcmut">Khung 15 tiết Bách Khoa</button>
          <button type="button" class="btn btn-sm" data-table="default">Mặc định 12 tiết</button>
        </div>
        <div class="sched-period-table">${rowsHtml(schedule.periodTable)}</div>`,
      onSubmit: async () => {
        const table = [...form.querySelectorAll('[data-period]')].map((row) => ({
          period: Number(row.dataset.period),
          start: row.querySelector('[data-field="start"]').value,
          end: row.querySelector('[data-field="end"]').value,
        }));
        const { syncedCount, syncedEventCount } = await updatePeriodTable(table);
        const total = syncedCount + syncedEventCount;
        return total > 0
          ? `Đã lưu bảng giờ tiết và cập nhật giờ của ${total} buổi.`
          : 'Đã lưu bảng giờ tiết.';
      },
    });
    form.addEventListener('click', (ev) => {
      const preset = ev.target.closest('[data-table]')?.dataset.table;
      if (!preset) return;
      form.querySelector('.sched-period-table').innerHTML = rowsHtml(
        preset === 'hcmut' ? HCMUT_PERIOD_TABLE : DEFAULT_PERIOD_TABLE
      );
    });
    form.querySelector('.sched-period-table input').focus();
  }

  function openDeleteModal(entryKind, item) {
    const isEvent = entryKind === 'event';
    const when = isEvent ? formatViDate(item.date) : DAY_LABELS[item.dayOfWeek];
    const scope = isEvent ? '' : ' Tất cả các tuần của buổi này sẽ bị xóa.';
    const { form } = openModal({
      title: isEvent ? 'Xóa lịch này?' : 'Xóa môn học?',
      submitLabel: 'Xóa',
      submitClass: 'btn-danger',
      body: `<p>Xóa <strong>${escapeHtml(courseTitle(item))}</strong> (${when}, ${item.startTime}–${item.endTime}) khỏi thời khóa biểu?${scope}</p>`,
      onSubmit: async () => {
        await (isEvent ? deleteScheduleEvent(item.id) : deleteScheduleItem(item.id));
        return isEvent ? 'Đã xóa lịch.' : 'Đã xóa môn học.';
      },
    });
    form.querySelector('.modal-footer [data-modal-close]').focus();
  }

  /* ---------- Events ---------- */

  const pageActions = {
    add: () => void openClassModal(),
    'add-event': () => openEventModal(),
    semester: openSemesterModal,
    import: openImportModal,
    'period-table': openPeriodTableModal,
    'prev-week': () => goToWeek(addDays(viewedWeekStart, -7)),
    'this-week': () => {
      shownGrid = ''; // back to today even when this week is already shown
      goToWeek(getWeekStartStr());
    },
    'next-week': () => goToWeek(addDays(viewedWeekStart, 7)),
    'first-week': () => goToWeek(semesterStart(schedule.semester)),
    'goto-week': (btn) => goToWeek(btn.dataset.week),
  };

  function onEntryAction(entryEl, action) {
    const { entry: entryKind, id, date } = entryEl.dataset;
    const isEvent = entryKind === 'event';
    const item = (isEvent ? schedule.events : schedule.items).find((it) => it.id === id);
    if (!item) return;
    if (action === 'toggle') {
      void run(
        () => (isEvent ? toggleEventActive(id) : toggleItemActive(id)),
        item.active ? 'Đã tắt nhắc.' : 'Đã bật nhắc.'
      );
    } else if (action === 'skip') {
      void run(() => toggleSkipDate(id, date), skipMessage(item.skippedDates.includes(date), date));
    } else if (action === 'session') {
      openSessionModal({ item, dateStr: date, skipped: item.skippedDates.includes(date) });
    } else if (action === 'delete') {
      openDeleteModal(entryKind, item);
    } else if (action === 'edit') {
      if (isEvent) openEventModal(item);
      else void openClassModal(item);
    }
  }

  function onClick(ev) {
    if (modalRoot.contains(ev.target)) return;

    const pill = ev.target.closest('.pill-btn');
    if (pill?.dataset.view) {
      view = pill.dataset.view;
      render();
      return;
    }
    if (pill?.dataset.mode) {
      const { mode } = pill.dataset;
      if (mode !== schedule.mode) void run(() => setDisplayMode(mode));
      return;
    }

    const actionEl = ev.target.closest('[data-action]');
    const entryEl = ev.target.closest('[data-entry]');
    if (entryEl) {
      // The whole grid card is clickable; list rows only react to their buttons
      const cardAction = entryEl.dataset.entry === 'event' ? 'edit' : 'session';
      const action = actionEl?.dataset.action || (entryEl.matches('.sched-card') ? cardAction : '');
      onEntryAction(entryEl, action);
    } else if (actionEl) {
      pageActions[actionEl.dataset.action]?.(actionEl);
    }
  }

  function onChange(ev) {
    const { value, dataset: { action } } = ev.target;
    if (action === 'jump-week' && value) {
      goToWeek(value);
    } else if (action === 'goto-date' && isValidDateStr(value) && value >= MIN_GOTO_DATE) {
      // A year being typed passes through values like 0202 first
      goToWeek(getWeekStartStr(value));
    }
  }

  container.addEventListener('click', onClick);
  container.addEventListener('change', onChange);
  const timer = setInterval(() => render(false), TICK_MS);
  render();

  return {
    refresh,
    addNew: pageActions.add,
    canLeave: () => !closeModal || canClose(),
    unmount() {
      disposed = true;
      clearInterval(timer);
      closeModal?.();
      container.removeEventListener('click', onClick);
      container.removeEventListener('change', onChange);
      container.innerHTML = '';
    },
  };
}
