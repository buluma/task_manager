import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addTask, backfillClosedAt, changeTask, nextKey } from './tasks.js';

const NOW = new Date(2026, 9, 22, 12).getTime();
let n = 0;
const ctx = { by: 'm2', now: NOW, newId: p => p + ++n };
const state = () => ({
  me: 'm1',
  members: [
    { id: 'm1', name: 'Me' },
    { id: 'm2', name: 'Ada' },
  ],
  projects: [
    { id: 'p1', key: 'GR', name: 'Tasks', seq: 4 },
    { id: 'p2', key: 'OPS', name: 'Ops' },
  ],
  tasks: [
    {
      id: 't1',
      key: 'GR-4',
      project: 'p1',
      title: 'Report',
      status: 'todo',
      assignee: null,
      priority: 'none',
      due: '2026-10-20',
      start: null,
      labels: [],
      subtasks: [{ id: 's1', title: 'a', done: true }],
      deps: [],
      recur: null,
      order: 3,
      created: 1,
      updated: 1,
    },
  ],
  activity: [],
});

test('nextKey counts on from the project counter, starting after 200 for a project without one', () => {
  const d = state();
  assert.equal(nextKey(d.projects[0]), 'GR-5');
  assert.equal(nextKey(d.projects[1]), 'OPS-201');
});

test('addTask fills the defaults, keys it from its project, puts it last and logs it', () => {
  const d = state();
  const t = addTask(d, d.projects[1], { title: 'Plan', status: 'backlog' }, ctx);
  assert.deepEqual(
    { ...t, id: undefined },
    {
      id: undefined,
      title: 'Plan',
      status: 'backlog',
      assignee: null,
      priority: 'none',
      due: '2026-10-24',
      start: '2026-10-22',
      labels: [],
      subtasks: [],
      deps: [],
      desc: '',
      estimate: null,
      fav: false,
      recur: null,
      created: NOW,
      updated: NOW,
      order: 4,
      project: 'p2',
      key: 'OPS-201',
    },
  );
  assert.deepEqual([d.activity[0].verb, d.activity[0].by, d.activity[0].task], ['created', 'm2', t.id]);
});

test('addTask keeps an id and key the caller gives, and never reuses a task id', () => {
  const d = state();
  assert.deepEqual([addTask(d, d.projects[0], { id: 'tX', key: 'GR-99' }, ctx).id, d.tasks.at(-1).key], ['tX', 'GR-99']);
  const ids = ['t1', 't7'];
  assert.equal(addTask(d, d.projects[0], {}, { ...ctx, newId: p => (p === 't' ? ids.shift() : p + ++n) }).id, 't7');
});

test('changeTask logs each change the way the activity feed shows it, and skips what did not change', () => {
  const d = state();
  const { changed } = changeTask(
    d,
    d.tasks[0],
    {
      title: 'Report',
      assignee: 'm2',
      priority: 'high',
      due: null,
      start: '2026-10-19',
      labels: ['x'],
      estimate: '3',
      cycle: '2026-10-12',
      recur: 'Weekly',
      deps: ['t9'],
    },
    ctx,
  );
  assert.deepEqual(d.activity.map(a => [a.verb, a.extra]).reverse(), [
    ['assigned', 'to Ada'],
    ['changed priority of', 'to High'],
    ['changed due date of', '(cleared)'],
    ['changed start date of', 'to 2026-10-19'],
    ['updated labels on', ''],
    ['estimated', '3'],
    ['added to this cycle', ''],
    ['set repeat on', 'weekly'],
    ['updated dependencies of', ''],
  ]);
  assert.deepEqual(
    changed.map(c => c.field),
    ['assignee', 'priority', 'due', 'start', 'labels', 'estimate', 'cycle', 'recur', 'deps'],
  );
  assert.equal(d.tasks[0].updated, NOW);
});

test('completing stamps the task and remembers where it was; moving logs from and to', () => {
  const d = state();
  const r = changeTask(d, d.tasks[0], { status: 'progress' }, ctx);
  assert.deepEqual([d.activity[0].verb, d.activity[0].extra, r.changed[0].from], ['moved', 'from To Do to In Progress', 'todo']);
  changeTask(d, d.tasks[0], { status: 'done' }, ctx);
  assert.deepEqual([d.tasks[0].completedAt, d.tasks[0].prevStatus, d.activity[0].verb], [NOW, 'progress', 'completed']);
});

test('completing a repeating task with a due date schedules a fresh copy, unless it is archived', () => {
  const d = state();
  d.tasks[0].recur = 'Weekly';
  const { next } = changeTask(d, d.tasks[0], { status: 'done' }, ctx);
  assert.deepEqual(
    [next.key, next.status, next.due, next.start, next.created, next.order, next.subtasks[0].done, 'completedAt' in next, 'prevStatus' in next],
    ['GR-5', 'todo', '2026-10-27', '2026-10-27', NOW, 4, false, false, false],
  );
  assert.deepEqual(
    d.activity.map(a => a.verb),
    ['created', 'completed'],
  );
  const e = state();
  Object.assign(e.tasks[0], { recur: 'Weekly', archived: true });
  assert.equal(changeTask(e, e.tasks[0], { status: 'done' }, ctx).next, undefined);
});

const recurrenceState = (recur = 'Weekly') => {
  const d = state();
  Object.assign(d.tasks[0], {
    due: '2026-11-01',
    recur,
    labels: ['old'],
    subtasks: [{ id: 's1', title: 'old sub', done: true }],
  });
  return d;
};
const recurrenceCtx = { ...ctx, now: Date.UTC(2026, 10, 1, 12) };
const recurrenceEdit = {
  due: '2026-11-10',
  labels: ['new'],
  recur: 'Monthly',
  subtasks: [{ id: 's2', title: 'new sub', done: false }],
};

for (const [order, patch] of [
  ['status first', { status: 'done', ...recurrenceEdit }],
  ['status last', { ...recurrenceEdit, status: 'done' }],
]) {
  test(`editing and completing a repeating task uses the final fields with ${order}`, () => {
    const d = recurrenceState();
    const { next } = changeTask(d, d.tasks[0], patch, recurrenceCtx);
    assert.deepEqual(
      { due: next.due, recur: next.recur, labels: next.labels, subtasks: next.subtasks.map(s => s.title) },
      { due: '2026-12-10', recur: 'Monthly', labels: ['new'], subtasks: ['new sub'] },
    );
    assert.equal(d.tasks.length, 2);
  });
}

test('turning repeat off while completing creates no successor', () => {
  const d = recurrenceState();
  const { next } = changeTask(d, d.tasks[0], { status: 'done', recur: null }, recurrenceCtx);
  assert.equal(next, undefined);
  assert.equal(d.tasks.length, 1);
});

test('turning repeat on while completing creates a successor', () => {
  const d = recurrenceState(null);
  const { next } = changeTask(d, d.tasks[0], { status: 'done', recur: 'Weekly' }, recurrenceCtx);
  assert.equal(next?.due, '2026-11-08');
  assert.equal(d.tasks.length, 2);
});

test('moving to another project re-keys the task from that project; archived goes through archive and restore', () => {
  const d = state();
  changeTask(d, d.tasks[0], { project: 'p2' }, ctx);
  assert.deepEqual([d.tasks[0].key, d.activity[0].extra], ['OPS-201', 'to Ops']);
  changeTask(d, d.tasks[0], { archived: true }, ctx);
  assert.deepEqual([d.tasks[0].archived, d.activity[0].verb], [true, 'archived']);
  changeTask(d, d.tasks[0], { archived: false }, ctx);
  assert.deepEqual([d.tasks[0].archived, d.activity[0].verb], [false, 'restored']);
});

test('new tasks start today and are due two days later unless dates are given or cleared', () => {
  const at = { ...ctx, now: new Date(2026, 9, 22, 23, 30).getTime() };
  const make = fields => addTask(state(), state().projects[0], { title: 'x', ...fields }, at);
  const dates = t => [t.start, t.due];
  assert.deepEqual(dates(make({})), ['2026-10-22', '2026-10-24']);
  assert.deepEqual(dates(make({ due: '2026-11-30' })), ['2026-10-22', '2026-11-30']);
  assert.deepEqual(dates(make({ start: '2026-11-01' })), ['2026-11-01', '2026-11-03'], 'due stays after a later start');
  assert.deepEqual(dates(make({ due: '2026-10-01' })), ['2026-10-01', '2026-10-01'], 'start stays on or before an earlier due');
  assert.deepEqual(dates(make({ due: null, start: null })), [null, null], 'cleared on purpose');
  assert.deepEqual(dates(make({ due: null })), ['2026-10-22', null]);
  assert.deepEqual(dates(make({ status: 'done' })), ['2026-10-22', '2026-10-24'], 'closed tasks get dates too');
  assert.deepEqual(dates(make({ status: 'cancelled' })), ['2026-10-22', '2026-10-24']);
  assert.deepEqual(dates(make({ status: 'backlog' })), ['2026-10-22', '2026-10-24'], 'backlog tasks get dates too');
  assert.deepEqual(dates(make({ status: 'backlog', due: '2026-11-30' })), ['2026-10-22', '2026-11-30'], 'a date given still counts');
  for (const status of ['todo', 'progress', 'review']) assert.deepEqual(dates(make({ status })), ['2026-10-22', '2026-10-24'], status);
});

test('new tasks use their estimate or a two-day deadline, including backlog tasks', () => {
  const at = { ...ctx, now: new Date(2026, 9, 22, 23, 30).getTime() };
  const make = fields => addTask(state(), state().projects[0], { title: 'x', ...fields }, at);
  assert.deepEqual([make({ status: 'backlog' }).start, make({ status: 'backlog' }).due], ['2026-10-22', '2026-10-24']);
  assert.equal(make({ estimate: '2h' }).due, '2026-10-23');
  assert.equal(make({ estimate: '3d' }).due, '2026-10-25');
  assert.equal(make({ estimate: 'unknown' }).due, '2026-10-24');
  assert.equal(make({ estimate: '2h', due: null }).due, null);
});

test('closing a task stamps closedAt, moving between done and cancelled keeps it, reopening clears it', () => {
  const data = state();
  const t = data.tasks[0];
  changeTask(data, t, { status: 'done' }, ctx);
  assert.equal(t.closedAt, NOW);
  changeTask(data, t, { status: 'cancelled' }, { ...ctx, now: NOW + 1000 });
  assert.equal(t.closedAt, NOW, 'still closed since the first close');
  changeTask(data, t, { status: 'todo' }, { ...ctx, now: NOW + 2000 });
  assert.equal(t.closedAt, null);
  changeTask(data, t, { status: 'cancelled' }, { ...ctx, now: NOW + 3000 });
  assert.equal(t.closedAt, NOW + 3000, 'cancelling stamps it too');
});

test('a task created closed is stamped; one created open is not', () => {
  const data = state();
  assert.equal(addTask(data, data.projects[0], { title: 'logged after the fact', status: 'done' }, ctx).closedAt, NOW);
  assert.equal(addTask(data, data.projects[0], { title: 'open' }, ctx).closedAt, undefined);
});

test('backfillClosedAt dates closed tasks from their activity, then completedAt, then updated', () => {
  const DAY = 864e5;
  const data = state();
  const base = data.tasks[0];
  data.tasks = [
    { ...base, id: 'done-logged', status: 'done', completedAt: NOW - 5 * DAY, updated: NOW },
    { ...base, id: 'cancel-logged', status: 'cancelled', updated: NOW },
    { ...base, id: 'done-no-log', status: 'done', completedAt: NOW - 7 * DAY, updated: NOW },
    { ...base, id: 'cancel-no-log', status: 'cancelled', updated: NOW - 9 * DAY },
    { ...base, id: 'already', status: 'done', closedAt: NOW - DAY, updated: NOW },
    { ...base, id: 'open-stale', status: 'todo', closedAt: NOW - DAY },
    { ...base, id: 'open', status: 'todo' },
  ];
  data.activity = [
    // newest first, as logActivity keeps it
    { id: 'a1', verb: 'completed', task: 'done-logged', at: NOW - 2 * DAY, extra: '' },
    { id: 'a2', verb: 'moved', task: 'cancel-logged', at: NOW - 3 * DAY, extra: 'from To Do to Cancelled' },
    { id: 'a3', verb: 'moved', task: 'cancel-logged', at: NOW - 4 * DAY, extra: 'from Backlog to To Do' },
    { id: 'a4', verb: 'completed', task: 'done-logged', at: NOW - 6 * DAY, extra: '' },
  ];
  assert.equal(backfillClosedAt(data), 5);
  const at = Object.fromEntries(data.tasks.map(t => [t.id, t.closedAt]));
  assert.deepEqual(at, {
    'done-logged': NOW - 2 * DAY,
    'cancel-logged': NOW - 3 * DAY,
    'done-no-log': NOW - 7 * DAY,
    'cancel-no-log': NOW - 9 * DAY,
    already: NOW - DAY,
    'open-stale': null,
    open: undefined,
  });
  assert.equal(backfillClosedAt(data), 0, 'a second run changes nothing');
});
