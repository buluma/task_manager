import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, emptyWorkspace, fields, S } from './app-harness.js';
import { normalizeState } from './state.js';

const { adoptState } = await import('../src/core/store.js');
const { viewOf } = await import('../src/shell/view-engine.js');
const { pageProject, projectListView } = await import('../src/pages/project.js');
const { pageTasks, tasksView } = await import('../src/pages/tasks.js');

function setup() {
  S.data = emptyWorkspace();
  const starter = S.data.projects[0];
  starter.workspace = 'work';
  for (const [id, key, workspace, extra] of [
    ['p2', 'WK', 'work', {}],
    ['p3', 'PE', 'personal', {}],
    ['p4', 'PV', 'work', { private: true, members: [] }],
  ]) {
    S.data.projects.push({ ...starter, id, key, workspace, ...extra });
    S.data.projOrder.push(id);
  }
  S.views = {};
  S.ui.route = 'tasks';
  S.ui.workspace = 'work';
  S.ui.params = {};
  S.ui.modals = [];
}

function act(name, dataset = {}) {
  app.A[name]({ dataset });
}

function nameView(name) {
  fields['#prompt-in'] = { value: name };
  try {
    act('promptSubmit');
  } finally {
    delete fields['#prompt-in'];
  }
}

test('Tasks actions save, reopen, update, revert, rename and delete scoped views', () => {
  setup();
  const plain = viewOf('tasks');
  plain.filters = [{ f: 'due', op: 'is', v: ['overdue'] }];
  plain.sort = { f: 'due', dir: -1 };
  plain.group = 'project';
  plain.mode = 'table';
  plain.hidden = ['start', 'created', 'deps', 'labels'];

  act('saveWorkspaceView');
  nameView('Overdue');
  const [saved] = S.data.savedViews;
  const tab = 'wv:' + saved.id;
  assert.equal(tasksView().key, tab);
  assert.equal(saved.project, null);
  assert.equal(saved.workspace, 'work');
  assert.equal(saved.layout, 'table');
  assert.equal(saved.visibleColumns.includes('labels'), false);
  assert.equal(saved.visibleColumns.includes('project'), true);
  assert.deepEqual(saved.filters, plain.filters);
  assert.deepEqual(saved.sort, plain.sort);
  assert.equal(saved.group, plain.group);
  assert.doesNotMatch(pageTasks(), />Modified</);
  act('toggleCol2', { key: tab, v: 'start' });
  act('toggleCol2', { key: tab, v: 'start' });
  assert.doesNotMatch(pageTasks(), />Modified</);

  act('saveWorkspaceView');
  nameView('oVeRdUe');
  assert.equal(S.data.savedViews.length, 1);
  act('setWorkspace', { v: 'all' });
  assert.equal(tasksView().key, 'tasks');
  assert.doesNotMatch(pageTasks(), /data-tab="wv:/);
  act('saveWorkspaceView');
  nameView('Overdue');
  const allTab = tasksView().key;
  assert.notEqual(allTab, tab);
  assert.equal(S.data.savedViews.length, 2);
  act('setWorkspace', { v: 'work' });
  assert.doesNotMatch(pageTasks(), new RegExp(`data-tab="${allTab}"`));
  act('go', { r: 'tasks', tab });
  act('setViewMode', { key: tab, v: 'board' });
  act('setGroup', { key: tab, v: 'priority' });
  act('toggleCol2', { key: tab, v: 'labels' });
  assert.match(pageTasks(), />Modified</);
  assert.equal(saved.layout, 'table');

  act('go', { r: 'tasks' });
  assert.equal(tasksView().key, 'tasks');
  const reloaded = normalizeState(JSON.parse(JSON.stringify({ data: S.data, views: S.views, prefs: {} })));
  adoptState(reloaded);
  act('go', { r: 'tasks', tab });
  assert.equal(tasksView().mode, 'board');
  assert.equal(viewOf(tab).group, 'priority');
  assert.deepEqual(viewOf(tab).filters, plain.filters);
  assert.deepEqual(viewOf(tab).sort, plain.sort);
  assert.equal(viewOf(tab).hidden.includes('labels'), false);
  assert.match(pageTasks(), />Modified</);

  act('revertWorkspaceView');
  assert.equal(S.views[tab], undefined);
  assert.equal(tasksView().mode, 'table');
  assert.doesNotMatch(pageTasks(), />Modified</);
  act('setViewMode', { key: tab, v: 'list' });
  act('updateWorkspaceView');
  assert.equal(S.data.savedViews[0].layout, 'list');
  assert.equal(S.views[tab], undefined);

  act('saveWorkspaceView');
  nameView('Second view');
  act('renameWorkspaceView');
  nameView('OVERDUE');
  assert.equal(S.data.savedViews[2].name, 'Second view');
  act('renameWorkspaceView');
  nameView('Review queue');
  assert.equal(S.data.savedViews[2].name, 'Review queue');
  act('setViewMode', { key: tasksView().key, v: 'board' });
  const deletedKey = tasksView().key;
  act('deleteWorkspaceView');
  assert.equal(S.data.savedViews.length, 2);
  assert.equal(S.views[deletedKey], undefined);
  assert.equal(tasksView().key, 'tasks');
});

test('saved queues use live Tasks visibility and project tabs still load project views', () => {
  setup();
  const row = (id, project, status = 'review', extra = {}) => ({
    id,
    key: 'TS-' + id,
    title: 'Task ' + id,
    project,
    status,
    due: '2000-01-01',
    deps: [],
    subtasks: [],
    labels: [],
    priority: 'none',
    created: 1,
    ...extra,
  });
  S.data.tasks = [
    row('1', 'p1'),
    row('2', 'p2', 'todo'),
    row('3', 'p3'),
    row('4', 'p4'),
    row('5', 'p1', 'review', { archived: true }),
    row('6', 'p1', 'done'),
    row('7', 'p2'),
    row('8', 'p1', 'review', { due: null }),
  ];
  S.data.comments.push({ id: 'linked', task: '7', text: 'PR: https://github.com/owner/repo/pull/4' });
  const plain = viewOf('tasks');
  plain.filters = [{ f: 'due', op: 'is', v: ['overdue'] }];
  act('saveWorkspaceView');
  nameView('Work Overdue');
  assert.deepEqual(
    tasksView().ts.map(task => task.id),
    ['1', '2', '7'],
  );

  act('go', { r: 'tasks' });
  plain.filters = [
    { f: 'status', op: 'is', v: ['review'] },
    { f: 'pr', op: 'is', v: ['no'] },
  ];
  act('saveWorkspaceView');
  nameView('In Review without a PR');
  assert.deepEqual(
    tasksView().ts.map(task => task.id),
    ['1', '8'],
  );
  S.data.tasks[0].status = 'done';
  assert.deepEqual(
    tasksView().ts.map(task => task.id),
    ['8'],
  );

  const workspaceId = S.data.savedViews[0].id;
  S.data.savedViews.push({ id: 'project-view', project: 'p1', name: 'Project Review', type: 'list', filters: plain.filters });
  act('go', { r: 'project', id: 'p1', tab: 'v:project-view' });
  assert.deepEqual(
    projectListView().ts.map(task => task.id),
    ['8'],
  );
  assert.match(pageProject(), /Project Review/);
  assert.doesNotMatch(pageProject(), /Work Overdue|In Review without a PR/);
  act('go', { r: 'project', id: 'p1', tab: 'v:' + workspaceId });
  assert.equal(projectListView(), null);
});

test('a workspace view deleted elsewhere leaves no draft, and an unknown view writes nothing', () => {
  setup();
  act('saveWorkspaceView');
  nameView('Kept');
  act('saveWorkspaceView');
  nameView('Gone');
  const [kept, gone] = S.data.savedViews;
  for (const view of [kept, gone]) {
    S.views['wv:' + view.id] = { ...viewOf('wv:' + view.id), q: 'draft' };
  }
  S.views['sv:project-view'] = { filters: [] };

  // Another device deleted "Gone"; this tab adopts the merged result with the draft still in its views.
  const state = structuredClone({ data: S.data, prefs: S.prefs, views: S.views });
  state.data.savedViews = state.data.savedViews.filter(view => view.id !== gone.id);
  adoptState(state);
  assert.deepEqual(Object.keys(S.views).sort(), ['sv:project-view', 'tasks', 'wv:' + kept.id].sort());

  const before = Object.keys(S.views).length;
  const transient = viewOf('wv:missing');
  assert.deepEqual(transient.filters, []);
  assert.equal(S.views['wv:missing'], undefined);
  assert.equal(Object.keys(S.views).length, before);
});
