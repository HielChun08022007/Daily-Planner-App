import { EXPENSE_CATEGORY_COLORS } from '../../shared/constants.js';

export const PRIMARY_EXPENSE_CATEGORIES = Object.freeze([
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
  'Khác',
]);

export const PRIMARY_INCOME_CATEGORIES = Object.freeze([
  'Tiền phụ cấp',
  'Tiền lương',
  'Tiền thưởng',
  'Học bổng',
  'Thu nhập phụ',
  'Thu nhập',
  'Khác',
]);

export const INCOME_ONLY_CATEGORIES = Object.freeze([
  'Thu nhập',
  'Tiền phụ cấp',
  'Tiền lương',
  'Tiền thưởng',
  'Học bổng',
  'Thu nhập phụ',
]);

const FALLBACK_COLOR = '#64748B';

/* ---------- Icon shapes (24x24 line art) ---------- */

const PLATE = '<circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="2"/><path d="M3 4v4a1.5 1.5 0 0 0 3 0V4M4.5 4v16"/><ellipse cx="19.5" cy="6.5" rx="1.5" ry="2.5"/><path d="M19.5 9v11"/>';
const COFFEE = '<path d="M4 9h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M17 10.5h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M8 3c-1 1 1 2 0 3M12.5 3c-1 1 1 2 0 3"/>';
const BOTTLE = '<path d="M10 3h4v3h-4z"/><path d="M10 6v1.5l-2.5 3V19a2 2 0 0 0 2 2h5a2 2 0 0 0 2-2v-8.5l-2.5-3V6"/><path d="M7.5 13h9M7.5 17h9"/>';
const TRAIN = '<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 11h14M12 3v8M8.5 14h.01M15.5 14h.01M8 17l-2 4M16 17l2 4"/>';
const FUEL_PUMP = '<path d="M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h12M7 6.5h4v4H7z"/><path d="M14 12h1.5a1.5 1.5 0 0 1 1.5 1.5V17a1.75 1.75 0 0 0 3.5 0V8.5l-3-3"/>';
const NOTEBOOK = '<path d="M12 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v4M8 3v18M11 7.5h3"/><path d="M19.5 11.5a1.4 1.4 0 0 1 2 2l-6 6-2.8.8.8-2.8z"/>';
const SMARTPHONE = '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 5h2M10.5 18.5h3"/>';
const T_SHIRT = '<path d="M8.5 3 3 6l2 5 2.5-1v11h9V10l2.5 1 2-5-5.5-3a3.5 3.5 0 0 1-7 0z"/>';
const LIPSTICK = '<path d="M9.5 11V6l5-3v8"/><path d="M8 11h8v4H8z"/><path d="M7 15h10v6H7z"/>';
const SCISSORS = '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>';
const GLASSES = '<path d="M3.5 6l6-1.5 1 4.5a3.1 3.1 0 0 1-6 1.5z"/><path d="M8.25 12.75l1.5 6M7.5 19.3l3.5-.9"/><path d="M20.5 6l-6-1.5-1 4.5a3.1 3.1 0 0 0 6 1.5z"/><path d="M15.75 12.75l-1.5 6M16.5 19.3l-3.5-.9M12 1.5V3"/>';
const PILL = '<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7z"/><path d="m8.5 8.5 7 7"/>';
const BOLT_BILL = '<path d="M5 3h14v18l-2.3-1.5-2.4 1.5-2.3-1.5L9.7 21l-2.4-1.5L5 21z"/><path d="m12.8 6.5-3.3 5h5l-3.3 5"/>';
const HOUSE = '<path d="m3 11 9-8 9 8"/><path d="M5 9.5V21h14V9.5M10 21v-6h4v6"/>';
const GAMEPAD = '<path d="M7 7h10a5 5 0 0 1 5 5v3a3 3 0 0 1-5.4 1.8L15.5 15h-7l-1.1 1.8A3 3 0 0 1 2 15v-3a5 5 0 0 1 5-5z"/><path d="M8 9.5v3M6.5 11h3M15.5 10h.01M17.5 12h.01"/>';
const PIGGY_BANK = '<circle cx="11" cy="3" r="1.5"/><path d="M5 10.5c1-2.5 3.7-4 7-4 1 0 2 .1 2.9.4L18 5v3.5c.8.7 1.4 1.5 1.7 2.5h1.8v4h-2.2c-.5.9-1.2 1.6-2.3 2.2V20h-3v-1.6c-1.3.2-2.7.2-4 0V20H7v-2.8c-1.6-1.1-2.5-2.6-2.5-4.2 0-.9.2-1.7.5-2.5z"/><path d="M10 9.5h3M16 11h.01M4.5 12.5c-1.5 0-2-1-2-2"/>';
const WALLET = '<path d="M18 9V4H5.5a2.5 2.5 0 0 0 0 5H20v11H5a2 2 0 0 1-2-2V6.5"/><path d="M20 12.5h-4a2 2 0 0 0 0 4h4"/>';
const GIFT = '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v9h14v-9M12 8v13"/><path d="M12 8c-2-5-6-5-6-2.3C6 7.2 7.5 8 12 8zM12 8c2-5 6-5 6-2.3C18 7.2 16.5 8 12 8z"/>';
const GRADUATION_CAP = '<path d="M2 9.5 12 5l10 4.5L12 14z"/><path d="M6 11.5V16c0 1.5 3 3 6 3s6-1.5 6-3v-4.5M22 9.5V15"/>';
const BANKNOTE = '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.75"/><path d="M6 12h.01M18 12h.01"/>';
const MILK_TEA = '<path d="M6.5 8h11l-1.4 13H7.9zM5 8h14M12 8l2-5.5M10.3 17.5h.01M13.5 17.7h.01M11.5 14.8h.01M14.3 14.9h.01"/>';
const CART = '<path d="M3 4h2.2l2.3 11.5h10l2-8H6"/><circle cx="9" cy="19.5" r="1.3"/><circle cx="16.5" cy="19.5" r="1.3"/>';
const PLANE = '<path d="M21 3 3 10.5l7 3.5 3.5 7z"/><path d="M21 3 10 14"/>';
const WIFI = '<path d="M3 9a13 13 0 0 1 18 0M6 12.5a8.5 8.5 0 0 1 12 0M9 16a4.2 4.2 0 0 1 6 0M12 19.5h.01"/>';
const TICKET = '<path d="M3 6h18v3.5a2.5 2.5 0 0 0 0 5V18H3v-3.5a2.5 2.5 0 0 0 0-5z"/><path d="M14.5 6v2M14.5 11v2M14.5 16v2"/>';
const DUMBBELL = '<path d="M7 7v10M4 9.5v5M17 7v10M20 9.5v5M7 12h10"/>';
const HEART = '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z"/>';
const WATER = '<path d="M12 3c3.5 4.2 6 7.3 6 10.5a6 6 0 0 1-12 0C6 10.3 8.5 7.2 12 3z"/>';
const WRENCH = '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>';
const TAG = '<path d="M3 4v7.2a2 2 0 0 0 .6 1.4l7.8 7.8a2 2 0 0 0 2.8 0l6.2-6.2a2 2 0 0 0 0-2.8l-7.8-7.8a2 2 0 0 0-1.4-.6H4a1 1 0 0 0-1 1z"/><path d="M7.5 7.5h.01"/>';

const ICONS = new Map([
  ['plate', { label: 'Ăn uống', shapes: PLATE }],
  ['coffee', { label: 'Cà phê', shapes: COFFEE }],
  ['milktea', { label: 'Trà sữa', shapes: MILK_TEA }],
  ['bottle', { label: 'Đồ dùng', shapes: BOTTLE }],
  ['cart', { label: 'Mua sắm', shapes: CART }],
  ['train', { label: 'Tàu xe', shapes: TRAIN }],
  ['fuel', { label: 'Xăng', shapes: FUEL_PUMP }],
  ['plane', { label: 'Du lịch', shapes: PLANE }],
  ['notebook', { label: 'Học tập', shapes: NOTEBOOK }],
  ['cap', { label: 'Trường học', shapes: GRADUATION_CAP }],
  ['phone', { label: 'Điện thoại', shapes: SMARTPHONE }],
  ['wifi', { label: 'Mạng', shapes: WIFI }],
  ['shirt', { label: 'Quần áo', shapes: T_SHIRT }],
  ['lipstick', { label: 'Mỹ phẩm', shapes: LIPSTICK }],
  ['scissors', { label: 'Cắt tóc', shapes: SCISSORS }],
  ['glasses', { label: 'Giao lưu', shapes: GLASSES }],
  ['ticket', { label: 'Vé', shapes: TICKET }],
  ['gamepad', { label: 'Trò chơi', shapes: GAMEPAD }],
  ['dumbbell', { label: 'Thể thao', shapes: DUMBBELL }],
  ['pill', { label: 'Thuốc', shapes: PILL }],
  ['heart', { label: 'Yêu thương', shapes: HEART }],
  ['bill', { label: 'Hóa đơn điện', shapes: BOLT_BILL }],
  ['water', { label: 'Nước', shapes: WATER }],
  ['house', { label: 'Nhà', shapes: HOUSE }],
  ['wrench', { label: 'Sửa chữa', shapes: WRENCH }],
  ['piggy', { label: 'Tiết kiệm', shapes: PIGGY_BANK }],
  ['wallet', { label: 'Ví', shapes: WALLET }],
  ['gift', { label: 'Quà', shapes: GIFT }],
  ['banknote', { label: 'Tiền', shapes: BANKNOTE }],
  ['tag', { label: 'Nhãn', shapes: TAG }],
]);

// Maps (not plain objects) so a custom category named like an Object.prototype key falls back safely.
const CATEGORY_ICONS = new Map([
  ['Ăn uống', 'plate'],
  ['Cafe', 'coffee'],
  ['Chi tiêu hàng ngày', 'bottle'],
  ['Đi lại', 'train'],
  ['Di chuyển', 'train'],
  ['Xăng', 'fuel'],
  ['Giáo dục', 'notebook'],
  ['Học tập', 'notebook'],
  ['Phí liên lạc', 'phone'],
  ['Quần áo', 'shirt'],
  ['Mỹ phẩm', 'lipstick'],
  ['Cắt tóc', 'scissors'],
  ['Phí giao lưu', 'glasses'],
  ['Y tế', 'pill'],
  ['Tiền điện', 'bill'],
  ['Hóa đơn', 'bill'],
  ['Tiền nhà', 'house'],
  ['Giải trí', 'gamepad'],
  ['Tiền phụ cấp', 'piggy'],
  ['Tiền lương', 'wallet'],
  ['Tiền thưởng', 'gift'],
  ['Học bổng', 'cap'],
  ['Thu nhập phụ', 'banknote'],
  ['Thu nhập', 'banknote'],
  ['Khác', 'tag'],
]);
const CATEGORY_COLORS = new Map(Object.entries(EXPENSE_CATEGORY_COLORS));

function iconSvg(shapes) {
  return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes}</svg>`;
}

export const CATEGORY_ICON_CHOICES = Object.freeze(
  [...ICONS].map(([key, { label, shapes }]) => ({ key, label, iconSvg: iconSvg(shapes) }))
);
export const CATEGORY_COLOR_CHOICES = Object.freeze([...new Set(CATEGORY_COLORS.values())]);

/* ---------- Category lists ---------- */

// The user's lists (budget.categories); a type without one uses the built-in list
let savedCategories = { expense: [], income: [] };

/** Call after loading the budget, so names, icons and colors below follow the user's changes. */
export function setSavedCategories(categories) {
  savedCategories = categories;
}

/** Categories of one type as `{ name, icon, color, hidden }`, hidden ones included. */
export function listCategories(type, categories = savedCategories) {
  if (categories[type].length > 0) return categories[type];
  const names = type === 'income' ? PRIMARY_INCOME_CATEGORIES : PRIMARY_EXPENSE_CATEGORIES;
  return names.map((name) => ({ name, icon: CATEGORY_ICONS.get(name), color: CATEGORY_COLORS.get(name), hidden: false }));
}

export function visibleCategoryNames(type) {
  return listCategories(type).filter((c) => !c.hidden).map((c) => c.name);
}

/**
 * Display metadata for a category of the given `type` ('income' or 'expense').
 * `name` is returned unescaped: callers must escape it before inserting it into HTML.
 */
export function getCategoryMeta(categoryName, type = 'expense') {
  const trimmed = typeof categoryName === 'string' ? categoryName.trim() : '';
  const name = trimmed || (type === 'income' ? 'Thu nhập' : 'Khác');
  const saved = savedCategories[type]?.find((c) => c.name === name);
  const icon = ICONS.get(saved?.icon) || ICONS.get(CATEGORY_ICONS.get(name)) || ICONS.get('tag');
  return {
    name,
    color: saved?.color || CATEGORY_COLORS.get(name) || FALLBACK_COLOR,
    iconSvg: iconSvg(icon.shapes),
  };
}
