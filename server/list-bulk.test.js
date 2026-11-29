import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, S, emptyWorkspace } from './app-harness.js';

const { pageTasks } = await import('../src/pages/tasks.js');
const { viewOf } = await import('../src/shell/view-engine.js');

function setup(filtered, collapsed = false) {
  const row = (id, priority) => ({
    id,
    key: id.toUpperCase(),
    title: id,
    project: 'p1',
    priority,
    status: 'todo',
    assignee: 'm1',
    labels: [],
    subtasks: [],
    deps: [],
  });
  S.data = emptyWorkspace();
  S.data.tasks = [row('t1', 'urgent'), row('t2', 'medium')];
  S.data.members.push({ ...S.data.members[0], id: 'm2', name: 'Other' });
  S.ui.route = 'tasks';
  S.ui.sel = new Set(['t1', 't2']);
  viewOf('tasks').filters = filtered ? [{ f: 'priority', v: ['urgent'] }] : [];

  viewOf('tasks').group = collapsed ? 'priority' : 'none';
  S.ui.collapsedGroups = collapsed ? { 'tasks:medium': true } : {};

  const html = pageTasks();
  assert.deepEqual(
    [...html.matchAll(/data-task-row="([^"]+)"/g)].map(([, id]) => id),
    filtered || collapsed ? ['t1'] : ['t1', 't2'],
  );
  assert.match(html, filtered || collapsed ? />1 selected</ : />2 selected</);
}

for (const [condition, filtered, collapsed] of [
  ['with an urgent priority filter', true, false],
  ['without a filter', false, false],
  ['with a collapsed priority group', false, true],
]) {
  const visibleOnly = filtered || collapsed;
  for (const [field, value] of [
    ['status', 'done'],
    ['assignee', 'm2'],
    ['priority', 'high'],
  ]) {
    test(`bulk ${field} updates only displayed selected rows ${condition}`, () => {
      setup(filtered, collapsed);
      const [first, second] = S.data.tasks;
      const original = second[field];
      app.A.bulkSet({ dataset: { f: field, v: value } });
      assert.equal(first[field], value);
      assert.equal(second[field], visibleOnly ? original : value);
      assert.deepEqual([...S.ui.sel], ['t1', 't2']);
    });
  }

  test(`bulk delete confirms and removes only displayed selected rows ${condition}`, () => {
    setup(filtered, collapsed);
    app.A.bulkDelete();
    const { title, ok } = S.ui.modals.at(-1);
    app.A.confirmOk();
    const count = visibleOnly ? '1 task' : '2 tasks';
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
