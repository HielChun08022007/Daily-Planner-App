import { formatCountdown } from './date-utils.js';

const DAY_MIN = 1440;

// Minutes before the deadline or exam
const REMIND_STEPS = [7 * DAY_MIN, 3 * DAY_MIN, DAY_MIN, 120, 60, 30, 15, 0];

export const DEFAULT_EVENT_REMIND_OFFSETS = Object.freeze([DAY_MIN, 60]);

/** Entries saved by older versions have no `remindOffsets` and keep their single reminder. */
export function getRemindOffsets(entity) {
  return entity.remindOffsets?.length > 0 ? entity.remindOffsets : [entity.remindBeforeMin];
}

export function formatRemindOffset(minutes) {
  if (minutes === 0) return 'Đúng giờ';
  return minutes % DAY_MIN === 0 ? `${minutes / DAY_MIN} ngày` : formatCountdown(minutes * 60_000);
}

/** Checkboxes named `remindOffsets`; a selected value outside the usual steps gets its own one. */
export function remindChoicesHtml(selected) {
  const steps = [...new Set([...REMIND_STEPS, ...selected])].sort((a, b) => b - a);
  return `
    <div class="remind-choices" role="group" aria-label="Nhắc trước">
      ${steps
        .map((minutes) => `
          <label class="remind-choice">
            <input type="checkbox" name="remindOffsets" value="${minutes}"${selected.includes(minutes) ? ' checked' : ''} />
            ${formatRemindOffset(minutes)}
          </label>`)
        .join('')}
    </div>`;
}

/** `remindBeforeMin` is the single reminder used by the browser extension, which ignores `remindOffsets`. */
export function readRemindFields(form) {
  const remindOffsets = new FormData(form).getAll('remindOffsets').map(Number);
  const early = remindOffsets.filter((minutes) => minutes > 0);
  return { remindOffsets, remindBeforeMin: early.length > 0 ? Math.min(DAY_MIN, ...early) : 0 };
}
