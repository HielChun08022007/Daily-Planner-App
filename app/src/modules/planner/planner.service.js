import { STORAGE_KEYS } from '../../shared/constants.js';
import { getWeekStartStr, isValidDateStr, toDateStr } from '../../shared/date-utils.js';
import { computePlanProgress } from '../../shared/format-utils.js';
import { generateId, sanitizePlan } from '../../shared/schema.js';
import { getKey, updateKey } from '../../shared/storage.js';

// Shared with the popup so both always show the same percentage
export { computePlanProgress as computeProgress };

function normalizeTargetDate(scope, targetDate) {
  const dateStr = isValidDateStr(targetDate) ? targetDate.trim() : toDateStr(new Date());
  return scope === 'week' ? getWeekStartStr(dateStr) : dateStr;
}

function requireText(value, message) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error(message);
  return text;
}

// Accepts plain strings (new, unchecked items) as well as checklist objects
function normalizeChecklist(checklist) {
  if (!Array.isArray(checklist)) return [];
  return checklist.map((c) => (typeof c === 'string' ? { text: c, done: false } : c));
}

function deriveStatus(checklist) {
  const doneCount = checklist.filter((c) => c.done).length;
  if (doneCount === 0) return 'todo';
  return doneCount === checklist.length ? 'done' : 'doing';
}

// Updaters must not throw inside updateKey(), so "not found" is reported after the queue settles
async function mutatePlan(id, mutate) {
  let found = false;
  const plans = await updateKey(STORAGE_KEYS.PLANS, (list) => {
    found = list.some((p) => p.id === id);
    if (!found) return undefined;
    return list.map((p) => (p.id === id ? mutate(p) : p));
  });
  if (!found) throw new Error('Không tìm thấy kế hoạch.');
  return plans.find((p) => p.id === id);
}

export async function listPlans() {
  return getKey(STORAGE_KEYS.PLANS);
}

export function getPlansForTarget(plans, scope, targetDate) {
  const target = normalizeTargetDate(scope, targetDate);
  return (plans || [])
    .filter((p) => p.scope === scope && p.targetDate === target)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

/** Plans of earlier days (or weeks) that are not finished, latest first. */
export function getUnfinishedBefore(plans, scope, targetDate) {
  const target = normalizeTargetDate(scope, targetDate);
  return (plans || [])
    .filter((p) => p.scope === scope && p.targetDate < target && p.status !== 'done')
    .sort((a, b) => b.targetDate.localeCompare(a.targetDate) || a.order - b.order);
}

/** Moves plans behind those already on `targetDate`; their checklists stay as they are. */
export async function movePlans(ids, targetDate) {
  return updateKey(STORAGE_KEYS.PLANS, (list) => {
    let order = list.reduce((max, p) => Math.max(max, p.order), 0);
    const moved = new Map(ids.map((id) => [id, ++order]));
    return list.map((p) => (moved.has(p.id)
      ? { ...p, targetDate: normalizeTargetDate(p.scope, targetDate), order: moved.get(p.id) }
      : p));
  });
}

export async function createPlan(payload = {}) {
  const title = requireText(payload.title, 'Vui lòng nhập tiêu đề kế hoạch.');
  const scope = payload.scope === 'week' ? 'week' : 'day';
  const draft = sanitizePlan({
    ...payload,
    id: generateId('p'),
    title,
    scope,
    targetDate: normalizeTargetDate(scope, payload.targetDate),
    checklist: normalizeChecklist(payload.checklist),
    createdAt: Date.now(),
  });
  const plans = await updateKey(STORAGE_KEYS.PLANS, (list) => {
    const siblings = getPlansForTarget(list, draft.scope, draft.targetDate);
    const order = siblings.reduce((max, p) => Math.max(max, p.order), 0) + 1;
    return [...list, { ...draft, order }];
  });
  return plans.find((p) => p.id === draft.id);
}

export async function updatePlan(id, patch = {}) {
  const changes = { ...patch };
  // A blank title would make the schema sanitizer drop the whole plan
  if ('title' in changes) changes.title = requireText(changes.title, 'Vui lòng nhập tiêu đề kế hoạch.');
  if ('checklist' in changes) changes.checklist = normalizeChecklist(changes.checklist);
  if (!isValidDateStr(changes.targetDate)) delete changes.targetDate;

  return mutatePlan(id, (plan) => {
    const next = { ...plan, ...changes, id: plan.id, createdAt: plan.createdAt };
    next.targetDate = normalizeTargetDate(next.scope, next.targetDate);
    return next;
  });
}

export async function deletePlan(id) {
  let removed = false;
  await updateKey(STORAGE_KEYS.PLANS, (list) => {
    const next = list.filter((p) => p.id !== id);
    removed = next.length !== list.length;
    return removed ? next : undefined;
  });
  return removed;
}

/** 'done' / 'todo' also check / uncheck every checklist item; 'doing' leaves them as they are. */
export async function setPlanStatus(id, status) {
  return mutatePlan(id, (plan) => {
    if (status !== 'done' && status !== 'todo') return { ...plan, status };
    const done = status === 'done';
    return { ...plan, status, checklist: plan.checklist.map((c) => ({ ...c, done })) };
  });
}

export async function addChecklistItem(planId, text) {
  const itemText = requireText(text, 'Vui lòng nhập nội dung mục con.');
  return mutatePlan(planId, (plan) => {
    const checklist = [...plan.checklist, { id: generateId('c'), text: itemText, done: false }];
    // A finished plan is no longer finished once it has new work
    const status = plan.status === 'done' ? deriveStatus(checklist) : plan.status;
    return { ...plan, checklist, status };
  });
}

export async function toggleChecklistItem(planId, itemId) {
  return mutatePlan(planId, (plan) => {
    if (!plan.checklist.some((c) => c.id === itemId)) return plan;
    const checklist = plan.checklist.map((c) => (c.id === itemId ? { ...c, done: !c.done } : c));
    return { ...plan, checklist, status: deriveStatus(checklist) };
  });
}

export async function deleteChecklistItem(planId, itemId) {
  return mutatePlan(planId, (plan) => {
    const checklist = plan.checklist.filter((c) => c.id !== itemId);
    const allDone = checklist.length > 0 && checklist.every((c) => c.done);
    return { ...plan, checklist, status: allDone ? 'done' : plan.status };
  });
}
