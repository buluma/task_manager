import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, S, emptyWorkspace, fields } from './app-harness.js';

const { renderPage } = await import('../src/shell/layout.js');
const { viewOf } = await import('../src/shell/view-engine.js');

function setup({ filtered = true, collapsed = false, route = 'tasks', params = {}, key = 'tasks', mode = 'list' } = {}) {
  const row = (id, priority, created) => ({
    id,
    key: id.toUpperCase(),
    title: id,
    project: 'p1',
    priority,
    status: 'todo',
    assignee: 'm1',
    created,
    labels: [],
    subtasks: [],
    deps: [],
  });
  S.data = emptyWorkspace();
  S.data.tasks = [row('t1', 'urgent', 2), row('t2', 'medium', 1)];
  S.data.members.push({ ...S.data.members[0], id: 'm2', name: 'Other' });
  S.views = {};
  S.ui.route = route;
  S.ui.params = params;
  S.ui.myView = 'list';
  S.ui.sel = new Set(['t1', 't2']);
  S.ui.modals = [];
  const view = viewOf(key);
  view.mode = mode;
  view.filters = filtered ? [{ f: 'priority', v: ['urgent'] }] : [];
  view.group = collapsed ? 'priority' : 'none';
  S.ui.collapsedGroups = collapsed ? { 'tasks:medium': true } : {};
}

function assertDisplayed(ids) {
  const html = renderPage();
  assert.deepEqual(
    [...html.matchAll(/data-task-row="([^"]+)"/g)].map(([, id]) => id),
    ids,
  );
  assert.ok(html.includes(`>${ids.length} selected<`));
}

function captureToast(run) {
  const messages = [];
  fields['#toasts'] = { appendChild: el => messages.push(el.innerHTML) };
  try {
    run();
  } finally {
    delete fields['#toasts'];
  }
  assert.equal(messages.length, 1);
  return messages[0];
}

for (const [condition, filtered, collapsed] of [
  ['with an urgent priority filter', true, false],
  ['without a filter', false, false],
  ['with a collapsed priority group', false, true],
]) {
  const visibleOnly = filtered || collapsed;
  const count = visibleOnly ? '1 task' : '2 tasks';
  const displayed = visibleOnly ? ['t1'] : ['t1', 't2'];
  for (const [field, value] of [
    ['status', 'done'],
    ['assignee', 'm2'],
    ['priority', 'high'],
  ]) {
    test(`bulk ${field} updates only displayed selected rows ${condition}`, () => {
      setup({ filtered, collapsed });
      assertDisplayed(displayed);
      const [first, second] = S.data.tasks;
      const original = second[field];
      const toast = captureToast(() => app.A.bulkSet({ dataset: { f: field, v: value } }));
      assert.ok(toast.includes(`>Updated ${count}<`));
      assert.equal(first[field], value);
      assert.equal(second[field], visibleOnly ? original : value);
      assert.deepEqual([...S.ui.sel], ['t1', 't2']);
    });
  }

  test(`bulk delete confirms and removes only displayed selected rows ${condition}`, () => {
    setup({ filtered, collapsed });
    assertDisplayed(displayed);
    app.A.bulkDelete();
    const { title, ok } = S.ui.modals.at(-1);
    const toast = captureToast(() => app.A.confirmOk());
    assert.ok(toast.includes(`>Deleted ${count}<`));
    assert.deepEqual(
      { title, ok, remaining: S.data.tasks.map(row => row.id) },
      {
        title: `Delete ${count}?`,
        ok: `Delete ${count}`,
        remaining: visibleOnly ? ['t2'] : [],
      },
    );
    assert.deepEqual([...S.ui.sel], visibleOnly ? ['t2'] : []);
  });
}

for (const [name, options] of [
  ['Project list', { route: 'project', params: { id: 'p1', tab: 'list' }, key: 'p:p1' }],
  ['Project saved list', { route: 'project', params: { id: 'p1', tab: 'v:urgent' }, key: 'sv:urgent' }],
  ['My Tasks list', { route: 'mytasks', key: 'mytasks' }],
  ['Cycles list', { route: 'cycles', key: 'cycles' }],
]) {
  test(`${name} bulk actions target only the displayed selection`, () => {
    setup(options);
    if (options.key === 'sv:urgent') {
      S.data.savedViews.push({ id: 'urgent', project: 'p1', name: 'Urgent', type: 'list', filters: viewOf(options.key).filters });
      delete S.views[options.key];
    }
    assertDisplayed(['t1']);
    const [first, second] = S.data.tasks;
    app.A.bulkSet({ dataset: { f: 'priority', v: 'high' } });
    assert.equal(first.priority, 'high');
    assert.equal(second.priority, 'medium');

    viewOf(options.key).filters = [{ f: 'priority', v: ['high'] }];
    app.A.bulkDelete();
    assert.equal(S.ui.modals.at(-1)?.title, 'Delete 1 task?');
    app.A.confirmOk();
    assert.deepEqual(
      S.data.tasks.map(row => row.id),
      ['t2'],
    );
  });
}

test('My Tasks bulk actions exclude the default-collapsed Completed group', () => {
  setup({ route: 'mytasks', key: 'mytasks', filtered: false });
  const [first, second] = S.data.tasks;
  second.status = 'done';
  assertDisplayed(['t1']);
  app.A.bulkSet({ dataset: { f: 'priority', v: 'high' } });
  assert.equal(first.priority, 'high');
  assert.equal(second.priority, 'medium');
});

test('Tasks table renders without the list bulk toolbar even when tasks are selected', () => {
  setup({ mode: 'table' });
  const html = renderPage();
  assert.match(html, /aria-label="Tasks table"/);
  assert.doesNotMatch(html, /data-a="bulkDelete"/);
});
