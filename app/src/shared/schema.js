import {
  DEFAULT_PERIOD_TABLE,
  EXPENSE_CATEGORIES,
  PRIORITIES,
  SCHEDULE_CLASS_TYPES,
  SCHEDULE_COLORS,
  SCHEDULE_EVENT_KINDS,
  SCHEMA_VERSION,
  STORAGE_KEYS,
} from './constants.js';
import { addDays, getIsoWeekday, getWeekStartStr, isValidDateStr, isValidTimeStr, parseLocalDateTime, toDateStr } from './date-utils.js';

export function generateId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function asStr(val, fallback = '') {
  return typeof val === 'string' ? val.trim() : fallback;
}

function asInt(val, fallback = 0, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function asEnum(val, allowed, fallback) {
  return allowed.includes(val) ? val : fallback;
}

export function createDefaultBudget() {
  return {
    dailyLimitVnd: 0,
    monthlyLimitVnd: 0,
    warnThresholdPct: 80,
    categoryLimits: {},
    categories: { expense: [], income: [] },
  };
}

export function createDefaultSemester() {
  return {
    name: '',
    week1Monday: null,
    totalWeeks: 22,
    holidays: [],
  };
}

export function createDefaultSchedule() {
  return {
    mode: 'periods',
    semester: createDefaultSemester(),
    periodTable: DEFAULT_PERIOD_TABLE.map((p) => ({ ...p })),
    items: [],
    events: [],
  };
}

export function createDefaultSettings() {
  return {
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
  };
}

export function createDefaultMeta() {
  return {
    schemaVersion: SCHEMA_VERSION,
    firedKeys: {},
    activeNotifications: {},
    autoStartPrompted: false,
    trayHintShown: false,
  };
}

export function createDefaultData() {
  return {
    [STORAGE_KEYS.TASKS]: [],
    [STORAGE_KEYS.PLANS]: [],
    [STORAGE_KEYS.EXPENSES]: [],
    [STORAGE_KEYS.BUDGET]: createDefaultBudget(),
    [STORAGE_KEYS.SCHEDULE]: createDefaultSchedule(),
    [STORAGE_KEYS.SETTINGS]: createDefaultSettings(),
    [STORAGE_KEYS.META]: createDefaultMeta(),
  };
}

/** Minutes before the event, earliest reminder first; empty means `remindBeforeMin` alone applies. */
function sanitizeRemindOffsets(raw) {
  const offsets = (Array.isArray(raw) ? raw : []).filter((n) => Number.isInteger(n) && n >= 0 && n <= 43200);
  return [...new Set(offsets)].sort((a, b) => b - a).slice(0, 10);
}

export function sanitizeTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = asStr(raw.title);
  if (!title) return null;
  const now = Date.now();
  const kind = asEnum(raw.kind, ['deadline', 'daily_habit'], 'deadline');
  const dueAt = kind === 'deadline' && raw.dueAt && parseLocalDateTime(raw.dueAt) ? raw.dueAt.slice(0, 16) : null;
  const dailyTime = kind === 'daily_habit' && isValidTimeStr(raw.dailyTime) ? raw.dailyTime.trim() : null;
  return {
    id: asStr(raw.id) || generateId('t'),
    title,
    note: asStr(raw.note),
    subject: asStr(raw.subject),
    kind,
    dueAt,
    dailyTime,
    repeat: asEnum(raw.repeat, ['none', 'daily', 'weekdays'], kind === 'daily_habit' ? 'daily' : 'none'),
    remindBeforeMin: asInt(raw.remindBeforeMin, 15, { min: 0, max: 1440 }),
    remindOffsets: kind === 'deadline' ? sanitizeRemindOffsets(raw.remindOffsets) : [],
    priority: asEnum(raw.priority, PRIORITIES, 'medium'),
    status: asEnum(raw.status, ['pending', 'done'], 'pending'),
    lastCompletedDate: isValidDateStr(raw.lastCompletedDate) ? raw.lastCompletedDate.trim() : null,
    snoozedUntil: Number.isFinite(Number(raw.snoozedUntil)) && Number(raw.snoozedUntil) > 0 ? Math.round(Number(raw.snoozedUntil)) : null,
    createdAt: asInt(raw.createdAt, now, { min: 0 }),
    updatedAt: asInt(raw.updatedAt, now, { min: 0 }),
  };
}

export function sanitizePlan(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = asStr(raw.title);
  if (!title) return null;
  const scope = asEnum(raw.scope, ['day', 'week'], 'day');
  const rawDate = isValidDateStr(raw.targetDate) ? raw.targetDate.trim() : toDateStr(new Date());
  const targetDate = scope === 'week' ? getWeekStartStr(rawDate) : rawDate;
  const checklist = Array.isArray(raw.checklist)
    ? raw.checklist
        .filter((c) => c && typeof c === 'object' && asStr(c.text))
        .map((c) => ({
          id: asStr(c.id) || generateId('c'),
          text: asStr(c.text),
          done: Boolean(c.done),
        }))
    : [];
  return {
    id: asStr(raw.id) || generateId('p'),
    title,
    scope,
    targetDate,
    priority: asEnum(raw.priority, PRIORITIES, 'medium'),
    status: asEnum(raw.status, ['todo', 'doing', 'done'], 'todo'),
    checklist,
    order: asInt(raw.order, 0, { min: 0 }),
    createdAt: asInt(raw.createdAt, Date.now(), { min: 0 }),
  };
}

export function sanitizeExpense(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const amount = Number(raw.amount);
  if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) return null;
  const type = asEnum(raw.type, ['expense', 'income'], 'expense');
  const category = asStr(raw.category) || (type === 'income' ? 'Thu nhập' : 'Khác');
  return {
    id: asStr(raw.id) || generateId('e'),
    type,
    amount,
    category: EXPENSE_CATEGORIES.includes(category) ? category : category,
    note: asStr(raw.note),
    date: isValidDateStr(raw.date) ? raw.date.trim() : toDateStr(new Date()),
    createdAt: asInt(raw.createdAt, Date.now(), { min: 0 }),
  };
}

/** The user's own category list of one type; empty means the built-in list is used. */
function sanitizeCategoryList(raw) {
  const list = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    const name = asStr(item?.name).normalize('NFC');
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    list.push({
      name,
      icon: asStr(item.icon),
      color: /^#[0-9a-f]{6}$/i.test(item.color) ? item.color : '',
      hidden: Boolean(item.hidden),
    });
  }
  // Something must stay selectable in the entry form
  if (list.length > 0 && list.every((c) => c.hidden)) list[0].hidden = false;
  return list;
}

export function sanitizeBudget(raw) {
  const def = createDefaultBudget();
  if (!raw || typeof raw !== 'object') return def;
  const categoryLimits = {};
  if (raw.categoryLimits && typeof raw.categoryLimits === 'object' && !Array.isArray(raw.categoryLimits)) {
    for (const [k, v] of Object.entries(raw.categoryLimits)) {
      const limit = Number(v);
      if (k && Number.isFinite(limit) && limit > 0) {
        categoryLimits[k] = Math.round(limit);
      }
    }
  }
  return {
    dailyLimitVnd: asInt(raw.dailyLimitVnd, def.dailyLimitVnd, { min: 0 }),
    monthlyLimitVnd: asInt(raw.monthlyLimitVnd, def.monthlyLimitVnd, { min: 0 }),
    warnThresholdPct: asInt(raw.warnThresholdPct, def.warnThresholdPct, { min: 10, max: 100 }),
    categoryLimits,
    categories: {
      expense: sanitizeCategoryList(raw.categories?.expense),
      income: sanitizeCategoryList(raw.categories?.income),
    },
  };
}

export function sanitizePeriodTable(rawTable) {
  if (!Array.isArray(rawTable) || rawTable.length === 0) {
    return DEFAULT_PERIOD_TABLE.map((p) => ({ ...p }));
  }
  const cleaned = rawTable
    .filter((p) => p && typeof p === 'object' && Number.isInteger(Number(p.period)) && isValidTimeStr(p.start) && isValidTimeStr(p.end))
    .map((p) => ({
      period: Number(p.period),
      start: p.start.trim(),
      end: p.end.trim(),
    }))
    .sort((a, b) => a.period - b.period);
  return cleaned.length > 0 ? cleaned : DEFAULT_PERIOD_TABLE.map((p) => ({ ...p }));
}

export function sanitizeHoliday(raw) {
  if (!raw || typeof raw !== 'object' || !isValidDateStr(raw.startDate)) return null;
  let startDate = raw.startDate.trim();
  let endDate = isValidDateStr(raw.endDate) ? raw.endDate.trim() : startDate;
  if (endDate < startDate) [startDate, endDate] = [endDate, startDate];
  return {
    id: asStr(raw.id) || generateId('hol'),
    label: asStr(raw.label) || 'Nghỉ lễ',
    startDate,
    endDate,
  };
}

export function sanitizeSemester(raw) {
  return {
    name: asStr(raw?.name),
    week1Monday: isValidDateStr(raw?.week1Monday) ? getWeekStartStr(raw.week1Monday.trim()) : null,
    totalWeeks: asInt(raw?.totalWeeks, 22, { min: 1, max: 30 }),
    holidays: Array.isArray(raw?.holidays) ? raw.holidays.map(sanitizeHoliday).filter(Boolean) : [],
  };
}

/** Sorted unique week numbers (1..30); null means every week. */
export function sanitizeWeeks(rawWeeks) {
  if (!Array.isArray(rawWeeks)) return null;
  const unique = [...new Set(rawWeeks.map(Number))]
    .filter((w) => Number.isInteger(w) && w >= 1 && w <= 30)
    .sort((a, b) => a - b);
  return unique.length > 0 ? unique : null;
}

function asPeriod(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function asColor(val, fallback) {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val) ? val : fallback;
}

function asCampus(val) {
  return asEnum(String(val ?? '').trim(), ['', '1', '2'], '');
}

function asCredits(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.min(20, Math.round(n * 10) / 10) : null;
}

function sanitizeDateList(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter(isValidDateStr).map((d) => d.trim()))].sort();
}

export function sanitizeScheduleItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const subject = asStr(raw.subject);
  if (!subject) return null;
  const dayOfWeek = asInt(raw.dayOfWeek, 1, { min: 1, max: 7 });
  const startTime = isValidTimeStr(raw.startTime) ? raw.startTime.trim() : '07:00';
  const endTime = isValidTimeStr(raw.endTime) ? raw.endTime.trim() : '07:50';
  const startPeriod = asPeriod(raw.startPeriod);
  const endPeriod = asPeriod(raw.endPeriod);
  const color = asColor(raw.color, SCHEDULE_COLORS[0]);
  return {
    id: asStr(raw.id) || generateId('s'),
    dayOfWeek,
    startPeriod,
    endPeriod,
    startTime,
    endTime,
    subject,
    room: asStr(raw.room),
    note: asStr(raw.note),
    remindBeforeMin: asInt(raw.remindBeforeMin, 15, { min: 0, max: 180 }),
    color,
    active: raw.active !== false,
    updatedAt: asInt(raw.updatedAt, 0, { min: 0 }), // 0: unknown, saved before this field existed
    courseCode: asStr(raw.courseCode),
    classType: asEnum(raw.classType, SCHEDULE_CLASS_TYPES, 'LT'),
    campus: asCampus(raw.campus),
    group: asStr(raw.group),
    credits: asCredits(raw.credits),
    weeks: sanitizeWeeks(raw.weeks),
    skippedDates: sanitizeDateList(raw.skippedDates),
  };
}

/** A dated, non-repeating entry: exam, make-up class or other. */
export function sanitizeScheduleEvent(raw) {
  const subject = asStr(raw?.subject);
  if (!subject || !isValidDateStr(raw?.date)) return null;
  const kind = asEnum(raw.kind, SCHEDULE_EVENT_KINDS, 'exam');
  return {
    id: asStr(raw.id) || generateId('sev'),
    kind,
    date: raw.date.trim(),
    startPeriod: asPeriod(raw.startPeriod),
    endPeriod: asPeriod(raw.endPeriod),
    startTime: isValidTimeStr(raw.startTime) ? raw.startTime.trim() : '07:00',
    endTime: isValidTimeStr(raw.endTime) ? raw.endTime.trim() : '08:50',
    subject,
    courseCode: asStr(raw.courseCode),
    room: asStr(raw.room),
    campus: asCampus(raw.campus),
    note: asStr(raw.note),
    remindBeforeMin: asInt(raw.remindBeforeMin, 60, { min: 0, max: 1440 }),
    remindOffsets: sanitizeRemindOffsets(raw.remindOffsets),
    color: asColor(raw.color, kind === 'exam' ? '#DC2626' : '#0891B2'),
    active: raw.active !== false,
    updatedAt: asInt(raw.updatedAt, 0, { min: 0 }),
  };
}

export function sanitizeSchedule(raw) {
  if (!raw || typeof raw !== 'object') return createDefaultSchedule();
  return {
    mode: asEnum(raw.mode, ['periods', 'time'], 'periods'),
    semester: sanitizeSemester(raw.semester),
    periodTable: sanitizePeriodTable(raw.periodTable),
    items: Array.isArray(raw.items) ? raw.items.map(sanitizeScheduleItem).filter(Boolean) : [],
    events: Array.isArray(raw.events) ? raw.events.map(sanitizeScheduleEvent).filter(Boolean) : [],
  };
}

export function sanitizeSettings(raw) {
  const def = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return def;
  const qh = raw.quietHours && typeof raw.quietHours === 'object' ? raw.quietHours : {};
  return {
    language: 'vi',
    currency: 'VND',
    theme: asEnum(raw.theme, ['system', 'light', 'dark'], def.theme),
    defaultSnoozeMin: asInt(raw.defaultSnoozeMin, def.defaultSnoozeMin, { min: 1, max: 120 }),
    defaultRemindBeforeMin: asInt(raw.defaultRemindBeforeMin, def.defaultRemindBeforeMin, { min: 0, max: 1440 }),
    silentNotifications: Boolean(raw.silentNotifications),
    quietHours: {
      enabled: Boolean(qh.enabled),
      start: isValidTimeStr(qh.start) ? qh.start.trim() : def.quietHours.start,
      end: isValidTimeStr(qh.end) ? qh.end.trim() : def.quietHours.end,
    },
    minimizeToTray: raw.minimizeToTray !== false,
    lastBackupAt: Number.isFinite(Number(raw.lastBackupAt)) && Number(raw.lastBackupAt) > 0 ? Math.round(Number(raw.lastBackupAt)) : null,
  };
}

export function sanitizeMeta(raw) {
  const def = createDefaultMeta();
  if (!raw || typeof raw !== 'object') return def;
  const firedKeys = {};
  if (raw.firedKeys && typeof raw.firedKeys === 'object' && !Array.isArray(raw.firedKeys)) {
    for (const [k, v] of Object.entries(raw.firedKeys)) {
      if (k && Number.isFinite(Number(v))) firedKeys[k] = Number(v);
    }
  }
  const activeNotifications = {};
  if (raw.activeNotifications && typeof raw.activeNotifications === 'object' && !Array.isArray(raw.activeNotifications)) {
    for (const [k, v] of Object.entries(raw.activeNotifications)) {
      if (k && v && typeof v === 'object') {
        activeNotifications[k] = {
          entityType: asStr(v.entityType),
          entityId: asStr(v.entityId),
          occurrenceKey: asStr(v.occurrenceKey),
        };
      }
    }
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    firedKeys,
    activeNotifications,
    autoStartPrompted: Boolean(raw.autoStartPrompted),
    trayHintShown: Boolean(raw.trayHintShown),
  };
}

export function sanitizeByKey(key, value) {
  switch (key) {
    case STORAGE_KEYS.TASKS:
      return Array.isArray(value) ? value.map(sanitizeTask).filter(Boolean) : [];
    case STORAGE_KEYS.PLANS:
      return Array.isArray(value) ? value.map(sanitizePlan).filter(Boolean) : [];
    case STORAGE_KEYS.EXPENSES:
      return Array.isArray(value) ? value.map(sanitizeExpense).filter(Boolean) : [];
    case STORAGE_KEYS.BUDGET:
      return sanitizeBudget(value);
    case STORAGE_KEYS.SCHEDULE:
      return sanitizeSchedule(value);
    case STORAGE_KEYS.SETTINGS:
      return sanitizeSettings(value);
    case STORAGE_KEYS.META:
      return sanitizeMeta(value);
    default:
      return value;
  }
}

export function createDemoData(todayStr = toDateStr(new Date())) {
  const now = Date.now();
  const tomorrow = addDays(todayStr, 1);
  const yesterday = addDays(todayStr, -1);
  const weekStart = getWeekStartStr(todayStr);
  const todayIso = getIsoWeekday(todayStr);
  const nextDayIso = todayIso === 7 ? 1 : todayIso + 1;
  const altDayIso = todayIso <= 5 ? todayIso + 2 : (todayIso + 2) - 7;

  return {
    [STORAGE_KEYS.TASKS]: [
      {
        id: 't_demo_1',
        title: 'Nộp báo cáo Lab tuần 5',
        note: 'Xuất file PDF nộp lên hệ thống LMS trước giờ khóa cổng',
        subject: 'Kỹ thuật số',
        kind: 'deadline',
        dueAt: `${todayStr}T23:59`,
        dailyTime: null,
        repeat: 'none',
        remindBeforeMin: 30,
        priority: 'high',
        status: 'pending',
        lastCompletedDate: null,
        snoozedUntil: null,
        createdAt: now - 86400000,
        updatedAt: now - 3600000,
      },
      {
        id: 't_demo_2',
        title: 'Ôn tập mạch RLC nối tiếp',
        note: 'Giải lại 3 bài tập cuối chương trong slide',
        subject: 'Giải tích mạch',
        kind: 'deadline',
        dueAt: `${tomorrow}T19:00`,
        dailyTime: null,
        repeat: 'none',
        remindBeforeMin: 20,
        priority: 'medium',
        status: 'pending',
        lastCompletedDate: null,
        snoozedUntil: null,
        createdAt: now - 72000000,
        updatedAt: now - 72000000,
      },
      {
        id: 't_demo_3',
        title: 'Luyện 20 từ vựng tiếng Anh chuyên ngành',
        note: 'Dùng Anki hoặc flashcard',
        subject: 'Anh văn',
        kind: 'daily_habit',
        dueAt: null,
        dailyTime: '20:30',
        repeat: 'daily',
        remindBeforeMin: 0,
        priority: 'medium',
        status: 'pending',
        lastCompletedDate: yesterday,
        snoozedUntil: null,
        createdAt: now - 172800000,
        updatedAt: now - 86400000,
      },
      {
        id: 't_demo_4',
        title: 'Kiểm tra lại slide thuyết trình nhóm',
        note: 'Đồng bộ số liệu phần biểu đồ',
        subject: 'Kỹ năng mềm',
        kind: 'deadline',
        dueAt: `${yesterday}T18:00`,
        dailyTime: null,
        repeat: 'none',
        remindBeforeMin: 15,
        priority: 'high',
        status: 'pending',
        lastCompletedDate: null,
        snoozedUntil: null,
        createdAt: now - 259200000,
        updatedAt: now - 172800000,
      },
      {
        id: 't_demo_5',
        title: 'Hoàn thành bài quiz C99 chương Con trỏ',
        note: 'Đã đạt 9/10 điểm',
        subject: 'Ngôn ngữ lập trình',
        kind: 'deadline',
        dueAt: `${todayStr}T10:00`,
        dailyTime: null,
        repeat: 'none',
        remindBeforeMin: 15,
        priority: 'low',
        status: 'done',
        lastCompletedDate: todayStr,
        snoozedUntil: null,
        createdAt: now - 150000000,
        updatedAt: now - 1800000,
      },
    ],
    [STORAGE_KEYS.PLANS]: [
      {
        id: 'p_demo_1',
        title: 'Ôn tập chương 3 & hoàn thiện báo cáo Lab',
        scope: 'day',
        targetDate: todayStr,
        priority: 'high',
        status: 'doing',
        checklist: [
          { id: 'c_demo_1', text: 'Đọc lại slide tóm tắt lý thuyết', done: true },
          { id: 'c_demo_2', text: 'Kiểm tra bảng số liệu mô phỏng', done: true },
          { id: 'c_demo_3', text: 'Viết phần kết luận & xuất PDF', done: false },
        ],
        order: 1,
        createdAt: now - 14400000,
      },
      {
        id: 'p_demo_2',
        title: 'Tổng hợp ghi chú Giải tích mạch',
        scope: 'day',
        targetDate: todayStr,
        priority: 'medium',
        status: 'todo',
        checklist: [
          { id: 'c_demo_4', text: 'Tóm tắt phương pháp thế nút', done: false },
          { id: 'c_demo_5', text: 'Làm 2 đề giữa kỳ mẫu', done: false },
        ],
        order: 2,
        createdAt: now - 10800000,
      },
      {
        id: 'p_demo_3',
        title: 'Dọn dẹp góc học tập & chuẩn bị sách vở tuần mới',
        scope: 'day',
        targetDate: todayStr,
        priority: 'low',
        status: 'done',
        checklist: [
          { id: 'c_demo_6', text: 'Sắp xếp tài liệu môn học', done: true },
        ],
        order: 3,
        createdAt: now - 7200000,
      },
      {
        id: 'p_demo_4',
        title: 'Hoàn thành đồ án mini cuối môn',
        scope: 'week',
        targetDate: weekStart,
        priority: 'high',
        status: 'doing',
        checklist: [
          { id: 'c_demo_7', text: 'Chốt yêu cầu & sơ đồ khối', done: true },
          { id: 'c_demo_8', text: 'Code module chính', done: false },
          { id: 'c_demo_9', text: 'Chạy test & quay video demo', done: false },
        ],
        order: 1,
        createdAt: now - 200000000,
      },
    ],
    [STORAGE_KEYS.EXPENSES]: [
      {
        id: 'e_demo_1',
        type: 'income',
        amount: 3500000,
        category: 'Thu nhập',
        note: 'Sinh hoạt phí tháng',
        date: addDays(todayStr, -4),
        createdAt: now - 345600000,
      },
      {
        id: 'e_demo_2',
        type: 'expense',
        amount: 45000,
        category: 'Ăn uống',
        note: 'Cơm trưa + trà đá',
        date: todayStr,
        createdAt: now - 7200000,
      },
      {
        id: 'e_demo_3',
        type: 'expense',
        amount: 35000,
        category: 'Ăn uống',
        note: 'Cà phê sữa ngồi học bài',
        date: todayStr,
        createdAt: now - 3600000,
      },
      {
        id: 'e_demo_4',
        type: 'expense',
        amount: 55000,
        category: 'Di chuyển',
        note: 'Đổ xăng đầy bình',
        date: yesterday,
        createdAt: now - 90000000,
      },
      {
        id: 'e_demo_5',
        type: 'expense',
        amount: 120000,
        category: 'Học tập',
        note: 'In giáo trình & tài liệu Lab',
        date: addDays(todayStr, -2),
        createdAt: now - 172800000,
      },
      {
        id: 'e_demo_6',
        type: 'expense',
        amount: 85000,
        category: 'Giải trí',
        note: 'Xem phim cuối tuần với nhóm',
        date: addDays(todayStr, -3),
        createdAt: now - 259200000,
      },
      {
        id: 'e_demo_7',
        type: 'expense',
        amount: 180000,
        category: 'Hóa đơn',
        note: 'Tiền mạng & 4G tháng này',
        date: addDays(todayStr, -4),
        createdAt: now - 340000000,
      },
    ],
    [STORAGE_KEYS.BUDGET]: {
      dailyLimitVnd: 100000,
      monthlyLimitVnd: 3500000,
      warnThresholdPct: 80,
      categoryLimits: {
        'Ăn uống': 1800000,
        'Giải trí': 400000,
        'Học tập': 500000,
      },
    },
    [STORAGE_KEYS.SCHEDULE]: {
      mode: 'periods',
      periodTable: DEFAULT_PERIOD_TABLE.map((p) => ({ ...p })),
      items: [
        {
          id: 's_demo_1',
          dayOfWeek: todayIso,
          startPeriod: 1,
          endPeriod: 2,
          startTime: '06:00',
          endTime: '07:50',
          subject: 'Giải tích mạch',
          room: 'B1-304',
          note: 'Mang máy tính bỏ túi',
          remindBeforeMin: 15,
          color: '#2563EB',
          active: true,
        },
        {
          id: 's_demo_2',
          dayOfWeek: todayIso,
          startPeriod: 8,
          endPeriod: 10,
          startTime: '13:00',
          endTime: '15:50',
          subject: 'Thí nghiệm Kỹ thuật số',
          room: 'H2-201',
          note: 'In sẵn báo cáo chuẩn bị',
          remindBeforeMin: 20,
          color: '#7C3AED',
          active: true,
        },
        {
          id: 's_demo_3',
          dayOfWeek: nextDayIso,
          startPeriod: 3,
          endPeriod: 5,
          startTime: '08:00',
          endTime: '10:50',
          subject: 'Ngôn ngữ lập trình C',
          room: 'C5-102',
          note: 'Mang laptop thực hành',
          remindBeforeMin: 15,
          color: '#059669',
          active: true,
        },
        {
          id: 's_demo_4',
          dayOfWeek: altDayIso,
          startPeriod: 7,
          endPeriod: 8,
          startTime: '12:00',
          endTime: '13:50',
          subject: 'Anh văn chuyên ngành',
          room: 'B4-405',
          note: 'Nộp bài nói nhóm',
          remindBeforeMin: 15,
          color: '#D97706',
          active: true,
        },
      ],
    },
    [STORAGE_KEYS.SETTINGS]: createDefaultSettings(),
    [STORAGE_KEYS.META]: createDefaultMeta(),
  };
}
