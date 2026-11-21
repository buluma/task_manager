import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depCandidates } from './deps.js';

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
