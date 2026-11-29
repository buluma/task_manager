import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app, fields, page, S, emptyWorkspace } from './app-harness.js';
import { TEAMS_SEED } from '../src/core/constants.js';
import { fmtDate } from '../src/core/utils.js';

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = {
    id: 't1',
    key: 'GR-1',
    project: 'p1',
    title: 'Water plants',
    status: 'progress',
    due: '2026-11-20',
    start: null,
    recur: 'Weekly',
    subtasks: [],
    deps: [],
    labels: [],
    order: 1,
    created: 1,
    updated: 1,
  };
  const workspace = emptyWorkspace();
  workspace.projects[0].seq = 1;
  S.data = { ...workspace, teams: TEAMS_SEED.map(x => ({ ...x })), tasks: [original] };

  const toasts = [];
  fields['#toasts'] = { appendChild: el => toasts.push(el) };
  page.createElement = () => {
    const undo = {};
    return {
      undo,
      querySelector: selector => (selector === '.ta' ? undo : {}),
      setAttribute() {},
      classList: { add() {} },
      remove() {},
    };
  };
  t.after(() => {
    delete fields['#toasts'];
    delete page.createElement;
  });

  return {
    original,
    toasts,
    toggle: () => app.A.toggleDone({ dataset: { id: original.id } }),
    successors: () => S.data.tasks.filter(task => task.id !== original.id),
    undo: () => toasts.findLast(el => el.innerHTML.includes('Completed')).undo.onclick(),
  };
}

test('completion Undo removes the untouched weekly successor before completing again', t => {
  const { original, toggle, successors, undo } = setup(t);
  toggle();
  const [first] = successors();
  assert.equal(first.due, '2026-11-27');

  app.updateTask(original.id, { title: 'Water all plants' });
  undo();
  assert.equal(original.status, 'progress');
  assert.equal(original.title, 'Water all plants');

  toggle();
  assert.equal(successors().length, 1);
  assert.equal(successors()[0].due, first.due);
  assert.notEqual(successors()[0].id, first.id);
});

test('completion Undo keeps an edited weekly successor', t => {
  const { original, toggle, successors, undo } = setup(t);
  toggle();
  const [next] = successors();
  app.updateTask(next.id, { title: 'Water the seedlings' });
  undo();

  assert.equal(original.status, 'progress');
  assert.deepEqual(
    successors().map(task => [task.id, task.title]),
    [[next.id, 'Water the seedlings']],
  );
});

test('applyPatch returns recurrence messages for callers to display', t => {
  const { original } = setup(t);
  assert.deepEqual(app.applyPatch(original, { status: 'progress' }), []);
  assert.deepEqual(app.applyPatch(original, { status: 'done' }), [`Next “Water plants” scheduled for ${fmtDate('2026-11-27')}`]);
});

test('bulk completion schedules one successor and shows its usual Undo toast', t => {
  const { original, successors, toasts } = setup(t);
  S.ui.pop = { key: 'p:p1' };
  app.A.colDoneAll({ dataset: { id: 'progress' } });

  assert.equal(original.status, 'done');
  assert.equal(successors().length, 1);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].innerHTML, /Marked 1 tasks as done/);
  assert.equal(typeof toasts[0].undo.onclick, 'function');
});
