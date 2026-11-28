import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addClosed, summarizeClosed } from './closed-totals.js';
import { cycleStats, pastCycles } from './cycles.js';

/* A mixed workspace: which tasks the server moves out doesn't matter here, only that the counts from the tasks
   left plus summarizeClosed(moved) equal the counts from all of them. */
const statuses = ['done', 'cancelled'];
const cycles = ['2026-09-07', '2026-09-14', '2026-09-21', null];
const all = [];
let n = 0;
for (const project of ['p1', 'p2'])
  for (const status of [...statuses, 'todo', 'progress'])
    for (const cycle of cycles)
      for (const assignee of ['m1', 'm2', null]) all.push({ id: `t${++n}`, project, status, cycle, past: n % 3 ? ['2026-08-31'] : [], assignee });
const moved = all.filter((t, i) => statuses.includes(t.status) && i % 2);
const kept = all.filter(t => !moved.includes(t));
const totals = summarizeClosed(moved);

const progress = (tasks, pid, c) => {
  const ts = tasks.filter(t => t.project === pid && t.status !== 'cancelled');
  const extra = c[pid] || { done: 0 };
  return [ts.filter(t => t.status === 'done').length + extra.done, ts.length + extra.done];
};

test('project counts: done, cancelled and progress are the same with the totals added', () => {
  for (const pid of ['p1', 'p2']) {
    assert.deepEqual(progress(kept, pid, totals), progress(all, pid, {}));
    for (const s of statuses)
      assert.equal(kept.filter(t => t.project === pid && t.status === s).length + totals[pid][s], all.filter(t => t.project === pid && t.status === s).length);
  }
});

test('member counts: closed tasks per assignee are the same with the totals added', () => {
  const sum = addClosed(totals, ['p1', 'p2']);
  for (const m of ['m1', 'm2']) {
    const closed = ts => ts.filter(t => t.assignee === m && statuses.includes(t.status)).length;
    assert.equal(closed(kept) + (sum.members[m] || 0), closed(all));
  }
});

test('cycle counts: cycleStats and pastCycles are the same with the totals added', () => {
  const sum = addClosed(totals, ['p1', 'p2']);
  for (const id of ['2026-08-31', ...cycles.filter(Boolean)]) assert.deepEqual(cycleStats(kept, id, sum), cycleStats(all, id));
  assert.deepEqual(pastCycles(kept, '2026-10-05', sum), pastCycles(all, '2026-10-05'));
});

test('addClosed sums only the projects asked for, and copes with no totals at all', () => {
  const one = addClosed(totals, ['p1']);
  assert.equal(one.done, totals.p1.done);
  assert.deepEqual(addClosed(undefined, ['p1']), { done: 0, cancelled: 0, members: {}, cycles: {} });
  assert.deepEqual(summarizeClosed([]), {});
});
