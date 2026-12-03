/* ---------- cycles: weekly, implicit, unfinished work rolls forward ----------
   A cycle is a calendar week named by the iso date of its first day. Tasks join one by setting
   `task.cycle`. Pure date-string math (UTC) so DST never shifts a boundary; no DOM, no store. */
const DAY = 864e5;
const toMs = s => Date.UTC(...s.split('-').map((n, i) => (i === 1 ? n - 1 : +n)));
const toIso = ms => new Date(ms).toISOString().slice(0, 10);

/* A real calendar date written YYYY-MM-DD (so 2026-02-30 is not one). */
export const isDate = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/* weekStart: 0 = Sunday … 6 = Saturday, same as the weekStart preference. */
export function cycleStart(date, weekStart) {
  const ms = toMs(date);
  const back = (new Date(ms).getUTCDay() - weekStart + 7) % 7;
  return toIso(ms - back * DAY);
}
export const cycleEnd = start => toIso(toMs(start) + 6 * DAY);

/* Moves every unfinished task from an earlier cycle into `current`, remembering where it has been.
   Done tasks stay in the cycle they were finished in. Returns how many moved. */
export function rollCycles(tasks, current) {
  let moved = 0;
  for (const t of tasks) {
    if (!t.cycle || t.cycle >= current || t.status === 'done' || t.status === 'cancelled' || t.archived) continue;
    (t.past ||= []).push(t.cycle);
    t.carried = (t.carried || 0) + 1;
    t.cycle = current;
    moved++;
  }
  return moved;
}

export const plannedInCycle = (t, id) => t.cycle === id || (t.past || []).includes(id);

export function cycleBucket(t, id) {
  if (!id || t.archived || t.status === 'cancelled' || !plannedInCycle(t, id)) return null;
  return t.cycle === id && t.status === 'done' ? 'done' : 'carried';
}

export function cycleBreakdown(tasks, id) {
  const groups = { done: [], carried: [] };
  for (const t of tasks) {
    const bucket = cycleBucket(t, id);
    if (bucket) groups[bucket].push(t);
  }
  return { ...groups, total: groups.done.length + groups.carried.length };
}

/* Planned work in cycle `id` that was carried in from an earlier cycle. Moved tasks are closed long ago, so the
   current cycle never needs their counts. */
export const carriedInto = (tasks, id) => tasks.filter(t => t.cycle === id && (t.past || []).length && cycleBucket(t, id)).length;

/* `closed` (optional) is addClosed's sum for tasks moved out of the state (closed-totals.js), counted in too. */
export function cycleStats(tasks, id, closed) {
  const { total, done, carried } = cycleBreakdown(tasks, id);
  const extra = closed?.cycles[id] || { total: 0, done: 0, carried: 0 };
  return { total: total + extra.total, done: done.length + extra.done, carried: carried.length + extra.carried };
}

export function pastCycles(tasks, current, closed) {
  const ids = new Set([...tasks.flatMap(t => [t.cycle, ...(t.past || [])]), ...Object.keys(closed?.cycles || {})].filter(Boolean));
  return [...ids]
    .filter(id => id < current)
    .sort()
    .reverse();
}
