/** Everything entered in `root` as one comparable string, fields without a name included. */
export function readFields(root) {
  return JSON.stringify(Array.from(
    root.querySelectorAll('input, select, textarea'),
    (el) => (el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value)
  ));
}

/**
 * Keeps a dialog with unsaved input open on a stray click outside or a single Esc.
 * `read()` returns what has been entered; the dialog must already hold its initial values.
 * @returns {(options?: { byEscape?: boolean }) => boolean} whether the dialog may close now
 */
export function createCloseGuard(read, showToast) {
  const initial = read();
  let warnedAbout = null;
  return ({ byEscape = false } = {}) => {
    const current = read();
    if (current === initial || (byEscape && current === warnedAbout)) return true;
    if (byEscape) warnedAbout = current;
    showToast(
      byEscape
        ? 'Nội dung chưa được lưu. Nhấn Esc lần nữa để đóng mà không lưu.'
        : 'Nội dung chưa được lưu. Bấm ✕ nếu muốn đóng mà không lưu.',
      'warning'
    );
    return false;
  };
}
