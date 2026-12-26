const vndFormatter = new Intl.NumberFormat('vi-VN');

export function formatVnd(amount, { showSign = false, compact = false } = {}) {
  const num = Number.isFinite(Number(amount)) ? Math.round(Number(amount)) : 0;
  const abs = Math.abs(num);
  let sign = '';
  if (num < 0) sign = '-';
  else if (showSign && num > 0) sign = '+';

  if (compact) {
    if (abs >= 1_000_000) {
      const m = (abs / 1_000_000).toFixed(abs % 1_000_000 === 0 ? 0 : 1).replace('.', ',');
      return `${sign}${m}tr`;
    }
    if (abs >= 1_000) {
      const k = Math.round(abs / 1_000);
      return `${sign}${k}k`;
    }
  }
  return `${sign}${vndFormatter.format(abs)} ₫`;
}

/** "50k", "1,5tr", "1tr2", "1tr250", "1tr200k" in đồng; NaN for text that could be read in two ways. */
function parseShortVnd(raw) {
  // "nghìn" and "triệu" are often typed without accents
  const text = raw.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const simple = /^(\d+)(?:[.,](\d{1,2}))?\s*(k|nghin|ngan|tr|trieu)$/.exec(text);
  if (simple) {
    const unit = simple[3].startsWith('t') ? 1_000_000 : 1_000;
    return Number(simple[1]) * unit + Number((simple[2] || '').padEnd(2, '0')) * (unit / 100);
  }
  // Amount fields group digits by themselves, so a typed "1500k" arrives as "1.500k"
  const grouped = /^([1-9]\d{0,2}(?:\.\d{3})+)\s*(?:k|nghin|ngan)$/.exec(text);
  if (grouped) return Number(grouped[1].replaceAll('.', '')) * 1_000;
  // After "tr" one digit means hundreds of thousands, three digits or a "k" mean thousands
  const split = /^(\d+)\s*(?:tr|trieu)\s*(?:(\d)|(\d{3})|(\d{1,3})\s*(?:k|nghin|ngan))$/.exec(text);
  if (!split) return NaN;
  const thousands = split[2] ? Number(split[2]) * 100 : Number(split[3] || split[4]);
  return Number(split[1]) * 1_000_000 + thousands * 1_000;
}

export function parseVndInput(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0) return null;
    return raw;
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\s*(?:₫|đ|vnd)$/i, '');
  // Plain digits, or thousands groups using one consistent separator (never decimals)
  const isPlain = /^(?:\d+|\d{1,3}(?:(?:\.\d{3})+|(?:,\d{3})+|(?: \d{3})+))$/.test(cleaned);
  const val = isPlain ? Number(cleaned.replace(/[., ]/g, '')) : parseShortVnd(cleaned);
  if (!Number.isSafeInteger(val) || val <= 0) return null;
  return val;
}

const HTML_ESCAPE_MAP = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
});

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

export function clamp(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/** Each checklist item counts as one unit; a plan without a checklist counts as one unit itself. */
export function computePlanProgress(plans) {
  let totalItems = 0;
  let doneItems = 0;
  for (const plan of plans || []) {
    const checklist = Array.isArray(plan?.checklist) ? plan.checklist : [];
    const units = checklist.length > 0 ? checklist.length : 1;
    totalItems += units;
    if (plan?.status === 'done') {
      doneItems += units;
    } else if (checklist.length > 0) {
      doneItems += checklist.filter((c) => c.done).length;
    }
  }
  const pct = totalItems > 0 ? clamp(Math.round((doneItems / totalItems) * 100), 0, 100) : 0;
  return { totalItems, doneItems, pct };
}

export function resolveEffectiveTheme(theme) {
  if (theme === 'dark' || theme === 'light') return theme;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function applyTheme(theme) {
  if (typeof document === 'undefined' || !document.documentElement) return 'light';
  const effective = resolveEffectiveTheme(theme);
  document.documentElement.dataset.theme = effective;
  document.documentElement.dataset.themePref = theme || 'system';
  return effective;
}
