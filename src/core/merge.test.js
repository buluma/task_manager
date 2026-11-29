import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeState, revertState } from './merge.js';
import { addTask, changeTask } from './tasks.js';
import { normalizeState } from '../../server/state.js';

const task = (id, extra = {}) => ({ id, key: `GR-${id.slice(1)}`, project: 'p1', title: id, status: 'todo', labels: [], ...extra });
const ws = (tasks, extra = {}) => ({
  data: { projects: [{ id: 'p1', key: 'GR', seq: 2 }], tasks, activity: [], projOrder: ['p1'], ...extra },
  prefs: { theme: 'system' },
  views: {},
  collapsed: false,
});
const copy = v => JSON.parse(JSON.stringify(v));

test('Undo restores a deleted project, task and sidebar entry alongside a newly added project', () => {
  const before = ws([task('t1')]).data;
  const after = ws([], { projects: [], projOrder: [] }).data;
  const project = { id: 'p2', key: 'NEW', seq: 0 };
  const current = { ...after, projects: [project], projOrder: [project.id] };

  const restored = revertState(before, after, current);
  assert.deepEqual(restored.tasks, before.tasks);
  assert.deepEqual(restored.projects, [...before.projects, project]);
  assert.deepEqual(restored.projOrder, ['p1', 'p2']);
});

test('a side that changed nothing takes the other side whole', () => {
  const base = ws([task('t1'), task('t2')]);
  const theirs = copy(base);
  theirs.data.tasks[0].status = 'done';
  assert.deepEqual(mergeState(base, copy(base), theirs), { state: theirs, conflicts: [] });
  const mine = copy(base);
  mine.prefs.theme = 'dark';
  assert.deepEqual(mergeState(base, mine, copy(base)), { state: mine, conflicts: [] });
});

test('edits to different tasks, or different fields of one task, both survive', () => {
  const base = ws([task('t1'), task('t2')]);
  const mine = copy(base);
  const theirs = copy(base);
  mine.data.tasks[0].status = 'progress';
  mine.data.tasks[1].title = 'renamed by me';
  theirs.data.tasks[1].status = 'done';
  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.deepEqual(conflicts, []);
  assert.equal(state.data.tasks[0].status, 'progress');
  assert.equal(state.data.tasks[1].title, 'renamed by me');
  assert.equal(state.data.tasks[1].status, 'done');
});

test('the same field changed on both sides keeps theirs and reports where', () => {
  const base = ws([task('t1')]);
  const mine = copy(base);
  const theirs = copy(base);
  mine.data.tasks[0].status = 'review';
  theirs.data.tasks[0].status = 'done';
  mine.data.tasks[0].labels = ['Bug'];
  theirs.data.tasks[0].labels = ['Docs'];
  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.equal(state.data.tasks[0].status, 'done');
  assert.deepEqual(state.data.tasks[0].labels, ['Docs']);
  assert.deepEqual(conflicts, [
    ['data', 'tasks', 't1', 'status'],
    ['data', 'tasks', 't1', 'labels'],
  ]);
});

test('records added on both sides are all kept: newest-first lists get mine in front, appended lists at the end', () => {
  const base = ws([task('t1')], { activity: [{ id: 'a1' }] });
  const mine = copy(base);
  const theirs = copy(base);
  mine.data.activity.unshift({ id: 'a-mine' });
  theirs.data.activity.unshift({ id: 'a-theirs' });
  mine.data.tasks.push(task('t-mine'));
  theirs.data.tasks.push(task('t-theirs', { key: 'GR-9' }));
  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(
    state.data.activity.map(a => a.id),
    ['a-mine', 'a-theirs', 'a1'],
  );
  assert.deepEqual(
    state.data.tasks.map(t => t.id),
    ['t1', 't-theirs', 't-mine'],
  );
});

test('a delete wins over an untouched record, but not over an edit', () => {
  const base = ws([task('t1'), task('t2'), task('t3')]);
  const mine = copy(base);
  const theirs = copy(base);
  mine.data.tasks = mine.data.tasks.filter(t => t.id !== 't1'); // I delete t1; they leave it alone
  theirs.data.tasks = theirs.data.tasks.filter(t => t.id !== 't2'); // they delete t2 ...
  mine.data.tasks.find(t => t.id === 't2').title = 'still working on it'; // ... which I edited
  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.deepEqual(
    state.data.tasks.map(t => [t.id, t.title]),
    [
      ['t2', 'still working on it'],
      ['t3', 't3'],
    ],
  );
  assert.deepEqual(conflicts, [['data', 'tasks', 't2']]);
});

test('tasks created on both sides with the same key: mine is re-keyed after theirs', () => {
  const base = ws([task('t1')]);
  const mine = copy(base);
  const theirs = copy(base);
  mine.data.projects[0].seq = 3;
  mine.data.tasks.push(task('tm', { key: 'GR-3' }));
  theirs.data.projects[0].seq = 4;
  theirs.data.tasks.push(task('ta', { key: 'GR-3' }), task('tb', { key: 'GR-4' }));
  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(
    state.data.tasks.map(t => [t.id, t.key]),
    [
      ['t1', 'GR-1'],
      ['ta', 'GR-3'],
      ['tb', 'GR-4'],
      ['tm', 'GR-5'],
    ],
  );
  assert.equal(state.data.projects[0].seq, 5);
});

test('lists without ids (an order, tags) changed on both sides keep theirs', () => {
  const base = ws([], { projOrder: ['p1', 'p2'] });
  const mine = copy(base);
  const theirs = copy(base);
  mine.data.projOrder = ['p2', 'p1'];
  theirs.data.projOrder = ['p1', 'p2', 'p3'];
  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.deepEqual(state.data.projOrder, ['p1', 'p2', 'p3']);
  assert.deepEqual(conflicts, [['data', 'projOrder']]);
});

test('the inputs are left untouched', () => {
  const base = ws([task('t1')]);
  const mine = copy(base);
  const theirs = copy(base);
  mine.data.tasks[0].status = 'done';
  theirs.data.tasks.push(task('t2'));
  const before = copy([base, mine, theirs]);
  const { state } = mergeState(base, mine, theirs);
  state.data.tasks[0].title = 'mutated';
  assert.deepEqual([base, mine, theirs], before);
});

test('a cycle roll made by both the tab and the server is counted once', async () => {
  const { rollCycles } = await import('./cycles.js');
  const base = ws([task('t1', { cycle: '2026-10-05' }), task('t2')]);
  const mine = copy(base);
  const theirs = copy(base);
  rollCycles(mine.data.tasks, '2026-10-12');
  mine.data.tasks[1].title = 'edited in the tab';
  rollCycles(theirs.data.tasks, '2026-10-12');
  const { state } = mergeState(base, mine, theirs);
  const t = state.data.tasks[0];
  assert.deepEqual([t.cycle, t.carried, t.past], ['2026-10-12', 1, ['2026-10-05']]);
  assert.equal(state.data.tasks[1].title, 'edited in the tab');
});

const memberRemovalBase = ws([task('t1', { assignee: null }), task('t2', { title: 'old title' })], {
  me: 'm1',
  members: [
    { id: 'm1', name: 'One' },
    { id: 'm2', name: 'Two' },
  ],
  projects: [{ id: 'p1', key: 'GR', name: 'Tasks', seq: 2, members: ['m1'] }],
});

test('an assignee added concurrently with member removal is cleared and reported', () => {
  const mine = copy(memberRemovalBase);
  const theirs = copy(memberRemovalBase);
  mine.data.tasks[0].assignee = 'm2';
  mine.data.tasks[1].title = 'new title';
  theirs.data.members.pop();

  const { state: merged, conflicts } = mergeState(memberRemovalBase, mine, theirs);
  assert.equal(merged.data.tasks[0].assignee, null);
  assert.deepEqual(conflicts, [['data', 'tasks', 't1', 'assignee']]);
  assert.doesNotThrow(() => normalizeState(structuredClone(merged)));
  assert.equal(merged.data.tasks[1].title, 'new title');
});

test('a project member added concurrently with member removal is dropped and reported', () => {
  const mine = copy(memberRemovalBase);
  const theirs = copy(memberRemovalBase);
  mine.data.projects[0].members = ['m1', 'm2'];
  mine.data.tasks[1].title = 'new title';
  theirs.data.members.pop();

  const { state: merged, conflicts } = mergeState(memberRemovalBase, mine, theirs);
  assert.deepEqual(merged.data.projects[0].members, ['m1']);
  assert.deepEqual(conflicts, [['data', 'projects', 'p1', 'members', 'm2']]);
  assert.doesNotThrow(() => normalizeState(structuredClone(merged)));
  assert.equal(merged.data.tasks[1].title, 'new title');
});

function moveSeed(tasks) {
  return normalizeState(
    ws(tasks, {
      projects: [
        { id: 'p1', key: 'GR', name: 'Great', seq: 2 },
        { id: 'p2', key: 'OT', name: 'Other', seq: 2 },
      ],
      members: [{ id: 'm1', name: 'Owner' }],
      me: 'm1',
      projOrder: ['p1', 'p2'],
    }),
  );
}

function branchCtx(branch) {
  let next = 0;
  return { now: Date.UTC(2026, 10, 29), newId: prefix => `${prefix}-${branch}-${++next}` };
}

test('tasks moved on both sides keep distinct keys', () => {
  const base = moveSeed([task('o1', { key: 'OT-1', project: 'p2' }), task('o2', { key: 'OT-2', project: 'p2' })]);
  const mine = copy(base);
  const theirs = copy(base);
  changeTask(mine.data, mine.data.tasks[0], { project: 'p1' }, branchCtx('mine'));
  changeTask(theirs.data, theirs.data.tasks[1], { project: 'p1' }, branchCtx('theirs'));

  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.doesNotThrow(() => normalizeState(state));
  assert.equal(state.data.tasks.find(t => t.id === 'o2').key, 'GR-3');
  assert.equal(state.data.tasks.find(t => t.id === 'o1').key, 'GR-4');
  assert.ok(state.data.projects.find(p => p.id === 'p1').seq >= 4);
  assert.deepEqual(conflicts, []);
});

test('a moved task is rekeyed when a server-created task took its key', () => {
  const base = moveSeed([task('t1', { key: 'GR-2' }), task('o1', { key: 'OT-1', project: 'p2' })]);
  const mine = copy(base);
  const theirs = copy(base);
  changeTask(mine.data, mine.data.tasks[1], { project: 'p1' }, branchCtx('mine'));
  const added = addTask(theirs.data, theirs.data.projects[0], { title: 'Server task' }, branchCtx('theirs'));

  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.doesNotThrow(() => normalizeState(state));
  assert.equal(state.data.tasks.find(t => t.id === added.id).key, 'GR-3');
  assert.equal(state.data.tasks.find(t => t.id === 'o1').key, 'GR-4');
  assert.ok(state.data.projects.find(p => p.id === 'p1').seq >= 4);
  assert.deepEqual(conflicts, []);
});

test('opposite dependencies from two writers keep the saved edge and report the dropped local edge', () => {
  const base = ws([task('t1', { deps: [] }), task('t2', { deps: [] }), task('t3', { deps: [] })], {
    me: 'm1',
    members: [{ id: 'm1', name: 'Me' }],
    projects: [{ id: 'p1', key: 'GR', name: 'Tasks', seq: 3 }],
  });
  const mine = copy(base);
  const theirs = copy(base);
  mine.data.tasks[0].deps = ['t2', 't3'];
  mine.data.tasks[1].title = 'Local title';
  theirs.data.tasks[1].deps = ['t1'];
  theirs.data.tasks[2].title = 'Saved title';

  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.deepEqual(
    state.data.tasks.map(t => t.deps),
    [['t3'], ['t1'], []],
  );
  assert.deepEqual(
    state.data.tasks.map(t => t.title),
    ['t1', 'Local title', 'Saved title'],
  );
  assert.deepEqual(conflicts, [['data', 'tasks', 't1', 'deps', 't2']]);
  assert.doesNotThrow(() => normalizeState(state));
});
