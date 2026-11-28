/* ---------- counts for tasks moved out of the state ----------
   The server keeps tasks closed long ago in closed.json (server/closed.js) rather than in the state the app holds,
   and puts their counts in data.closedTotals, per project, so progress, cycle, member and overview figures still
   count them and the workspace and private-project filters still apply. Moved tasks are all done or cancelled,
   and never archived. The counts follow cycleStats: a cycle counts the tasks planned in it (now or before being
   carried), except cancelled ones. */
const empty = () => ({ done: 0, cancelled: 0, members: {}, cycles: {} });

export function summarizeClosed(tasks) {
  const out = {};
  for (const t of tasks) {
    if (t.status !== 'done' && t.status !== 'cancelled') continue;
    const p = (out[t.project] ??= empty());
    p[t.status]++;
    if (t.assignee) p.members[t.assignee] = (p.members[t.assignee] || 0) + 1;
    if (t.status === 'cancelled') continue;
    for (const id of new Set([t.cycle, ...(t.past || [])].filter(Boolean))) {
      const c = (p.cycles[id] ??= { total: 0, done: 0, carried: 0 });
      c.total++;
      if (t.cycle === id) c.done++;
      else c.carried++;
    }
  }
  return out;
}

/* The totals of the given projects added together (the projects a page can see). */
export function addClosed(totals, projectIds) {
  const sum = empty();
  for (const id of projectIds) {
    const p = totals?.[id];
    if (!p) continue;
    sum.done += p.done || 0;
    sum.cancelled += p.cancelled || 0;
    for (const [m, n] of Object.entries(p.members || {})) sum.members[m] = (sum.members[m] || 0) + n;
    for (const [id, c] of Object.entries(p.cycles || {})) {
      const s = (sum.cycles[id] ??= { total: 0, done: 0, carried: 0 });
      s.total += c.total;
      s.done += c.done;
      s.carried += c.carried;
    }
  }
  return sum;
}
