import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reopenMoved, restoreRefs } from './closed-work.js';

const NOW = Date.UTC(2026, 10, 28, 12);
let n = 0;
const ctx = { by: 'm1', now: NOW, newId: p => p + ++n };
const workspace = () => ({
  me: 'm1',
  members: [{ id: 'm1', name: 'Me' }],
  projects: [{ id: 'p1', key: 'GR', name: 'Tasks', seq: 9 }],
  priorities: [{ id: 'high', name: 'High', w: 3 }],
  tasks: [{ id: 't2', key: 'GR-2', project: 'p1', title: 'still here', status: 'todo', deps: [] }],
  comments: [],
  activity: [],
});
const moved = () => ({
  id: 't1',
  key: 'GR-1',
  project: 'p1',
  title: 'old',
  status: 'done',
  assignee: 'm-gone',
  priority: 'level-gone',
  deps: ['t2', 't-purged'],
  closedAt: NOW - 90 * 864e5,
  completedAt: NOW - 90 * 864e5,
});

test('restoreRefs clears a removed member or priority level and drops dependencies on tasks that are gone', () => {
  const t = moved();
  restoreRefs(workspace(), t);
  assert.equal(t.assignee, null);
  assert.equal(t.priority, 'none');
  assert.deepEqual(t.deps, ['t2']);
  const kept = { ...moved(), assignee: 'm1', priority: 'high' };
  restoreRefs(workspace(), kept);
  assert.equal(kept.assignee, 'm1');
  assert.equal(kept.priority, 'high');
});

test('reopenMoved puts the task back with its comments, reopened to To Do and logged', () => {
  const data = workspace();
  const t = reopenMoved(data, moved(), [{ id: 'c1', task: 't1', text: 'note' }], ctx);
  assert.equal(t.status, 'todo');
  assert.equal(t.closedAt, null);
  assert.ok(data.tasks.includes(t));
  assert.deepEqual(
    data.comments.map(c => c.id),
    ['c1'],
  );
  assert.equal(data.activity[0].verb, 'moved');
  assert.equal(data.activity[0].task, 't1');
});

test('reopenMoved refuses when the task is already back, its project is gone or its key is taken', () => {
  const data = workspace();
  reopenMoved(data, moved(), [], ctx);
  assert.throws(() => reopenMoved(data, moved(), [], ctx), /already/);
  assert.throws(() => reopenMoved({ ...workspace(), projects: [] }, moved(), [], ctx), /project/);
  const taken = workspace();
  taken.tasks.push({ id: 't9', key: 'GR-1', project: 'p1', title: 'reused key', status: 'todo', deps: [] });
  assert.throws(() => reopenMoved(taken, moved(), [], ctx), /GR-1/);
});
