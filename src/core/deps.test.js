import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocking, depCandidates, depCycle } from './deps.js';

const projects = [
  { id: 'pA', workspace: 'personal' },
  { id: 'pB' }, // no workspace: Personal
  { id: 'pW', workspace: 'work' },
  { id: 'pOld', workspace: 'personal', archived: true },
  { id: 'pHidden', workspace: 'personal', private: true },
];
const tk = (id, project, extra = {}) => ({ id, project, deps: [], ...extra });
const ids = list => list.map(t => t.id);
const all = () => true;

test('offers open tasks from every project in the same workspace, its own project first', () => {
  const tasks = [tk('b1', 'pB'), tk('a1', 'pA'), tk('a2', 'pA'), tk('w1', 'pW'), tk('b2', 'pB')];
  assert.deepEqual(ids(depCandidates({ projects, tasks }, tasks[1], all)), ['a2', 'b1', 'b2']);
});

test('leaves out the task itself, archived tasks, archived projects and projects the viewer cannot see', () => {
  const tasks = [tk('a1', 'pA'), tk('a2', 'pA', { archived: true }), tk('o1', 'pOld'), tk('h1', 'pHidden'), tk('b1', 'pB')];
  const canSee = p => !p.private;
  assert.deepEqual(ids(depCandidates({ projects, tasks }, tasks[0], canSee)), ['b1']);
});

test('keeps a dependency it already has from another workspace, so it can still be removed', () => {
  const tasks = [tk('a1', 'pA', { deps: ['w1', 'gone'] }), tk('w1', 'pW'), tk('w2', 'pW')];
  assert.deepEqual(ids(depCandidates({ projects, tasks }, tasks[0], all)), ['w1']);
});

test('a task in a Work project is offered Work tasks only', () => {
  const tasks = [tk('w1', 'pW'), tk('a1', 'pA'), tk('w2', 'pW')];
  assert.deepEqual(ids(depCandidates({ projects, tasks }, tasks[0], all)), ['w2']);
});

test('depCycle finds the chain that adding a dependency would close, or null', () => {
  // a waits for b, b waits for c
  const tasks = [tk('a', 'pA', { deps: ['b'] }), tk('b', 'pA', { deps: ['c'] }), tk('c', 'pA'), tk('d', 'pA')];
  const data = { projects, tasks };
  assert.deepEqual(depCycle(data, tasks[2], 'a'), ['a', 'b', 'c'], 'c waiting for a closes a → b → c');
  assert.deepEqual(depCycle(data, tasks[1], 'a'), ['a', 'b'], 'the direct case');
  assert.equal(depCycle(data, tasks[0], 'c'), null, 'a waiting for c too is fine');
  assert.equal(depCycle(data, tasks[3], 'a'), null);
  assert.equal(depCycle(data, tasks[2], 'gone'), null, 'a missing task has no dependencies');
});

test('depCycle stops on cycles already in the data', () => {
  const tasks = [tk('a', 'pA', { deps: ['b'] }), tk('b', 'pA', { deps: ['a'] }), tk('c', 'pA')];
  assert.equal(depCycle({ projects, tasks }, tasks[2], 'a'), null);
});

test('the picker leaves out tasks that would close a cycle, but keeps ones it already depends on', () => {
  const tasks = [tk('a', 'pA', { deps: ['b'] }), tk('b', 'pA', { deps: ['c'] }), tk('c', 'pA'), tk('d', 'pA')];
  assert.deepEqual(ids(depCandidates({ projects, tasks }, tasks[2], all)), ['d']);
  assert.deepEqual(ids(depCandidates({ projects, tasks }, tasks[0], all)), ['b', 'c', 'd']);
});

test('blocking lists the open and closed tasks waiting for a task, wherever they are, but not archived ones', () => {
  const tasks = [
    tk('a', 'pA'),
    tk('w', 'pW', { deps: ['a'] }),
    tk('b', 'pB', { deps: ['c', 'a'] }),
    tk('x', 'pA', { deps: ['a'], archived: true }),
    tk('c', 'pA'),
  ];
  assert.deepEqual(ids(blocking({ projects, tasks }, tasks[0])), ['w', 'b']);
  assert.deepEqual(ids(blocking({ projects, tasks }, tasks[4])), ['b']);
  assert.deepEqual(ids(blocking({ projects, tasks }, tasks[1])), []);
});
