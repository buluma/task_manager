import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app, fields, S, emptyWorkspace } from './app-harness.js';
import { TEAMS_SEED } from '../src/core/constants.js';
import { allTasks } from '../src/core/store.js';
const { viewOf } = await import('../src/shell/view-engine.js');

function setup({ workspace = 'work', workStatus = 'active', starter = true } = {}) {
  const data = emptyWorkspace();
  const personal = data.projects[0];
  if (!starter) {
    data.projects = [];
    data.projOrder = [];
  }
  if (workStatus) {
    data.projects.push({ ...personal, id: 'pw', key: 'WK', name: 'Work project', workspace: 'work', status: workStatus });
    data.projOrder.push('pw');
  }
  S.data = { ...data, teams: TEAMS_SEED.map(team => ({ ...team })) };
  S.views = {};
  Object.assign(S.ui, { workspace, modals: [], composer: null, drawer: null, route: 'mytasks', params: {} });
}

function commitComposer(route, ctx, gb) {
  S.ui.route = route;
  S.ui.composer = { ctx, group: 'example', gb };
  fields['#composer-in'] = { value: 'Inline task', focus() {} };
  app.A.commitComposer();
  return S.data.tasks.at(-1);
}

for (const [name, route, gb] of [
  ['My Tasks', 'mytasks', { due: '2026-11-29' }],
  ['All tasks list', 'tasks', { priority: 'medium' }],
  ['All tasks board', 'tasks', { status: 'todo' }],
  ['Cycles', 'cycles', {}],
]) {
  test(`inline creation from ${name} stays in Work`, () => {
    setup();
    if (route === 'tasks') viewOf('tasks').mode = name.endsWith('board') ? 'board' : 'list';
    const task = commitComposer(route, route, gb);
    assert.equal(task.project, 'pw');
    assert.ok(allTasks().some(visible => visible.id === task.id));
  });
}

test('inline creation on a project page uses the current project', () => {
  setup({ workStatus: 'complete' });
  S.ui.params = { id: 'pw' };
  assert.equal(commitComposer('project', 'example', {}).project, 'pw');
});

for (const [name, options, dialogProject, createdProject] of [
  ['Work with an eligible project', {}, 'pw', 'pw'],
  ['Work with only a complete project', { workStatus: 'complete' }, 'p1', 'p1'],
  ['Work without a project', { workStatus: null }, 'p1', 'p1'],
  ['Personal', { workspace: 'personal' }, 'p1', 'p1'],
  ['Work without the starter project', { starter: false, workStatus: 'complete' }, 'p1', 'pw'],
]) {
  test(`dialog and composer defaults for ${name}`, () => {
    setup(options);
    app.A.newTask();
    assert.equal(S.ui.form.project, dialogProject);
    S.ui.modals = [];
    assert.equal(commitComposer('mytasks', 'mytasks', {}).project, createdProject);
  });
}

test('submitting the dialog and committing inline are safe with no projects', () => {
  setup({ starter: false, workStatus: null });
  app.A.newTask();
  assert.equal(S.ui.form.project, 'p1');
  fields['#f-title'] = { value: 'Dialog task' };
  fields['#f-desc'] = { value: '' };
  app.A.submitTask();
  assert.equal(S.data.tasks.length, 0);
  assert.equal(S.ui.modals.at(-1).type, 'task');
  S.ui.modals = [];
  assert.equal(commitComposer('mytasks', 'mytasks', {}), undefined);
});
