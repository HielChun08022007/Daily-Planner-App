import { STORAGE_KEYS } from '../../shared/constants.js';
import { getIsoWeekday, parseLocalDateTime, toDateStr } from '../../shared/date-utils.js';
import { generateId, sanitizeTask } from '../../shared/schema.js';
import { getKey, setMany, updateKey } from '../../shared/storage.js';

const INVALID_TASK_MESSAGE = 'Vui lòng nhập tên công việc.';

export function listTasks() {
  return getKey(STORAGE_KEYS.TASKS);
}

export async function createTask(payload) {
  const now = Date.now();
  const task = sanitizeTask({ ...payload, id: generateId('t'), createdAt: now, updatedAt: now });
  if (!task) throw new Error(INVALID_TASK_MESSAGE);
  await updateKey(STORAGE_KEYS.TASKS, (tasks) => [...tasks, task]);
  return task;
}

/** Applies `buildPatch(task)` atomically. Resolves to the updated task, or null if it no longer exists. */
async function patchTask(id, buildPatch) {
  let updated = null;
  let invalid = false;
  await updateKey(STORAGE_KEYS.TASKS, (tasks) => {
    const index = tasks.findIndex((t) => t.id === id);
    if (index === -1) return undefined;
    const current = tasks[index];
    updated = sanitizeTask({
      ...current,
      ...buildPatch(current),
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: Date.now(),
    });
    if (!updated) {
      invalid = true;
      return undefined;
    }
    tasks[index] = updated;
    return tasks;
  });
  if (invalid) throw new Error(INVALID_TASK_MESSAGE);
  return updated;
}

export function updateTask(id, patch) {
  return patchTask(id, () => patch);
}

/** Resolves to what `restoreTask` needs, or null if the task no longer exists. */
export async function deleteTask(id) {
  const { firedKeys } = await getKey(STORAGE_KEYS.META);
  let deleted = null;
  await updateKey(STORAGE_KEYS.TASKS, (tasks) => {
    const index = tasks.findIndex((t) => t.id === id);
    if (index === -1) return undefined;
    const ownKeys = Object.entries(firedKeys).filter(([key]) => key.includes(`task:${id}:`));
    deleted = { task: tasks[index], index, firedKeys: Object.fromEntries(ownKeys) };
    return tasks.filter((t) => t.id !== id);
  });
  return deleted;
}

/** Puts a task removed by `deleteTask` back in its old place. */
export async function restoreTask({ task, index, firedKeys }) {
  await updateKey(STORAGE_KEYS.TASKS, async (tasks) => {
    if (tasks.some((t) => t.id === task.id)) return undefined;
    tasks.splice(index, 0, task);
    // Without its task the scheduler forgets a reminder shown over a week ago and would show it again.
    // Written together: a check between two writes would forget it once more
    const meta = await getKey(STORAGE_KEYS.META);
    if (Object.keys(firedKeys).every((key) => Object.hasOwn(meta.firedKeys, key))) return tasks;
    await setMany({
      [STORAGE_KEYS.TASKS]: tasks,
      [STORAGE_KEYS.META]: { ...meta, firedKeys: { ...firedKeys, ...meta.firedKeys } },
    });
    return undefined;
  });
}

export function toggleTaskDone(id) {
  return patchTask(id, (task) => {
    const done = isTaskDoneToday(task);
    if (task.kind === 'daily_habit') {
      return { lastCompletedDate: done ? null : toDateStr(new Date()), snoozedUntil: null };
    }
    return { status: done ? 'pending' : 'done', snoozedUntil: null };
  });
}

/** The service worker picks up `snoozedUntil` through storage.onChanged and creates the alarm. */
export async function snoozeTask(id, minutes) {
  let snoozeMin = Number(minutes);
  if (!Number.isFinite(snoozeMin) || snoozeMin <= 0) {
    snoozeMin = (await getKey(STORAGE_KEYS.SETTINGS)).defaultSnoozeMin;
  }
  return patchTask(id, () => ({ snoozedUntil: Date.now() + snoozeMin * 60_000 }));
}

/** Habits reset every day; a deadline counts as done once it is completed. */
export function isTaskDoneToday(task, todayStr = toDateStr(new Date())) {
  return task.kind === 'daily_habit' ? task.lastCompletedDate === todayStr : task.status === 'done';
}

/** `now` accepts a Date or epoch milliseconds. */
export function isTaskOverdue(task, now = Date.now()) {
  if (task.kind !== 'deadline' || task.status === 'done') return false;
  const due = parseLocalDateTime(task.dueAt);
  return due !== null && due.getTime() < Number(now);
}

/** `filterKey`: all | today | upcoming | overdue | daily | done */
export function filterTasks(tasks, filterKey = 'all', now = Date.now()) {
  const nowDate = new Date(now);
  const todayStr = toDateStr(nowDate);
  const isWeekend = getIsoWeekday(nowDate) > 5;

  return tasks.filter((task) => {
    const isHabit = task.kind === 'daily_habit';
    const done = isTaskDoneToday(task, todayStr);
    switch (filterKey) {
      case 'today':
        if (done) return false;
        if (isHabit) return !(task.repeat === 'weekdays' && isWeekend);
        return Boolean(task.dueAt) && task.dueAt.slice(0, 10) === todayStr;
      case 'upcoming':
        return !isHabit && !done && (!task.dueAt || task.dueAt.slice(0, 10) > todayStr);
      case 'overdue':
        return isTaskOverdue(task, now);
      case 'daily':
        return isHabit;
      case 'done':
        return done;
      default:
        return true;
    }
  });
}

/** Subjects to suggest in the task form: those of the timetable first, then those only used in tasks. */
export function listSubjectSuggestions(schedule, tasks) {
  const byKey = new Map();
  return [[...schedule.items, ...schedule.events], tasks].flatMap((entries) => {
    const found = [];
    for (const { subject, courseCode } of entries) {
      const key = subject.normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
      if (!key) continue;
      if (!byKey.has(key)) {
        byKey.set(key, { subject, codes: new Set() });
        found.push(byKey.get(key));
      }
      if (courseCode) byKey.get(key).codes.add(courseCode);
    }
    return found.sort((a, b) => a.subject.localeCompare(b.subject, 'vi'));
  });
}

export function computeTaskStats(tasks, now = Date.now()) {
  const count = (key) => filterTasks(tasks, key, now).length;
  return {
    total: tasks.length,
    today: count('today'),
    upcoming: count('upcoming'),
    overdue: count('overdue'),
    daily: count('daily'),
    done: count('done'),
  };
}
