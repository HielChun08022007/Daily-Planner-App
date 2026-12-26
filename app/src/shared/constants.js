export const SCHEMA_VERSION = 1;

export const STORAGE_KEYS = Object.freeze({
  TASKS: 'tasks',
  PLANS: 'plans',
  EXPENSES: 'expenses',
  BUDGET: 'budget',
  SCHEDULE: 'schedule',
  SETTINGS: 'settings',
  META: '_meta',
});

export const BACKUP_KEYS = Object.freeze([
  STORAGE_KEYS.TASKS,
  STORAGE_KEYS.PLANS,
  STORAGE_KEYS.EXPENSES,
  STORAGE_KEYS.BUDGET,
  STORAGE_KEYS.SCHEDULE,
  STORAGE_KEYS.SETTINGS,
]);

export const ALL_STORAGE_KEYS = Object.freeze([
  ...BACKUP_KEYS,
  STORAGE_KEYS.META,
]);

export const ALARM_PREFIX = Object.freeze({
  RECONCILE: 'sys:reconcile',
  TASK: 'task:',
  SCHED: 'sched:',
  SNOOZE: 'snooze:',
});

export const RECONCILE_INTERVAL_MIN = 30;
export const CATCHUP_WINDOW_MIN = 15;
export const ROLLING_WINDOW_HOURS = 24;
export const FIRED_KEYS_RETENTION_DAYS = 7;

export const MSG_TYPES = Object.freeze({
  TEST_NOTIFICATION: 'TEST_NOTIFICATION',
  FORCE_RECONCILE: 'FORCE_RECONCILE',
});

export const PRIORITIES = Object.freeze(['high', 'medium', 'low']);

export const PRIORITY_LABELS = Object.freeze({
  high: 'Cao',
  medium: 'Trung bình',
  low: 'Thấp',
});

export const EXPENSE_CATEGORIES = Object.freeze([
  'Ăn uống',
  'Cafe',
  'Chi tiêu hàng ngày',
  'Đi lại',
  'Xăng',
  'Giáo dục',
  'Phí liên lạc',
  'Quần áo',
  'Mỹ phẩm',
  'Cắt tóc',
  'Phí giao lưu',
  'Y tế',
  'Tiền điện',
  'Tiền nhà',
  'Giải trí',
  'Di chuyển',
  'Học tập',
  'Hóa đơn',
  'Tiền phụ cấp',
  'Tiền lương',
  'Tiền thưởng',
  'Học bổng',
  'Thu nhập phụ',
  'Thu nhập',
  'Khác',
]);

export const EXPENSE_CATEGORY_COLORS = Object.freeze({
  'Ăn uống': '#F97316',
  'Cafe': '#B45309',
  'Chi tiêu hàng ngày': '#10B981',
  'Đi lại': '#C27803',
  'Xăng': '#FB7185',
  'Giáo dục': '#EF4444',
  'Phí liên lạc': '#64748B',
  'Quần áo': '#3B82F6',
  'Mỹ phẩm': '#EC4899',
  'Cắt tóc': '#34D399',
  'Phí giao lưu': '#EAB308',
  'Y tế': '#14B8A6',
  'Tiền điện': '#0EA5E9',
  'Tiền nhà': '#F43F5E',
  'Giải trí': '#A855F7',
  'Di chuyển': '#3B82F6',
  'Học tập': '#8B5CF6',
  'Hóa đơn': '#EF4444',
  'Tiền phụ cấp': '#F97316',
  'Tiền lương': '#3B82F6',
  'Tiền thưởng': '#10B981',
  'Học bổng': '#8B5CF6',
  'Thu nhập phụ': '#06B6D4',
  'Thu nhập': '#22C55E',
  'Khác': '#94A3B8',
});

// ISO weekday: 1 = Thứ 2 ... 7 = Chủ nhật
export const DAY_LABELS = Object.freeze({
  1: 'Thứ 2',
  2: 'Thứ 3',
  3: 'Thứ 4',
  4: 'Thứ 5',
  5: 'Thứ 6',
  6: 'Thứ 7',
  7: 'Chủ nhật',
});

export const DAY_SHORT_LABELS = Object.freeze({
  1: 'T2',
  2: 'T3',
  3: 'T4',
  4: 'T5',
  5: 'T6',
  6: 'T7',
  7: 'CN',
});

export const SCHEDULE_COLORS = Object.freeze([
  '#2563EB',
  '#7C3AED',
  '#0891B2',
  '#059669',
  '#D97706',
  '#DC2626',
  '#DB2777',
  '#4F46E5',
]);

export const DEFAULT_PERIOD_TABLE = Object.freeze([
  { period: 1, start: '06:00', end: '06:50' },
  { period: 2, start: '07:00', end: '07:50' },
  { period: 3, start: '08:00', end: '08:50' },
  { period: 4, start: '09:00', end: '09:50' },
  { period: 5, start: '10:00', end: '10:50' },
  { period: 6, start: '11:00', end: '11:50' },
  { period: 7, start: '12:00', end: '12:50' },
  { period: 8, start: '13:00', end: '13:50' },
  { period: 9, start: '14:00', end: '14:50' },
  { period: 10, start: '15:00', end: '15:50' },
  { period: 11, start: '16:00', end: '16:50' },
  { period: 12, start: '17:00', end: '17:50' },
]);

// Verified against the official HCMUT SV261 Google Calendar
export const HCMUT_PERIOD_TABLE = Object.freeze([
  { period: 1, start: '06:00', end: '06:50' },
  { period: 2, start: '07:00', end: '07:50' },
  { period: 3, start: '08:00', end: '08:50' },
  { period: 4, start: '09:00', end: '09:50' },
  { period: 5, start: '10:00', end: '10:50' },
  { period: 6, start: '11:00', end: '11:50' },
  { period: 7, start: '12:00', end: '12:50' },
  { period: 8, start: '13:00', end: '13:50' },
  { period: 9, start: '14:00', end: '14:50' },
  { period: 10, start: '15:00', end: '15:50' },
  { period: 11, start: '16:00', end: '16:50' },
  { period: 12, start: '17:00', end: '17:50' },
  { period: 13, start: '18:00', end: '18:50' },
  { period: 14, start: '18:50', end: '19:40' },
  { period: 15, start: '19:40', end: '20:30' },
]);

export const SCHEDULE_CLASS_TYPES = Object.freeze(['LT', 'BT/TN', 'BT', 'TN', 'other']);

export const SCHEDULE_EVENT_KINDS = Object.freeze(['exam', 'makeup', 'other']);

export const DEFAULT_VN_HOLIDAYS_HK262 = Object.freeze([
  { id: 'hol_hungvuong_2027', label: 'Giỗ Tổ Hùng Vương (10/3 ÂL)', startDate: '2027-04-16', endDate: '2027-04-16' },
  { id: 'hol_304_15_2027', label: 'Giải phóng miền Nam & Quốc tế Lao động', startDate: '2027-04-30', endDate: '2027-05-01' },
]);

export const DASHBOARD_TABS = Object.freeze([
  { hash: '#tasks', key: 'tasks', label: 'Nhắc việc' },
  { hash: '#planner', key: 'planner', label: 'Kế hoạch' },
  { hash: '#expenses', key: 'expenses', label: 'Chi tiêu' },
  { hash: '#schedule', key: 'schedule', label: 'Lịch học' },
  { hash: '#settings', key: 'settings', label: 'Cài đặt & Backup' },
]);
