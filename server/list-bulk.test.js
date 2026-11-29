import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, fields, page, S, emptyWorkspace } from './app-harness.js';

const { render } = await import('../src/shell/render.js');
const { viewOf } = await import('../src/shell/view-engine.js');

function setup(t, filtered) {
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

  const host = (fields['#app'] = {});
  const displayedRows = () => [...host.innerHTML.matchAll(/data-task-row="([^"]+)"/g)].map(([, taskRow]) => ({ dataset: { taskRow } }));
  page.root = {
    querySelector: () => null,
    querySelectorAll: selector => (selector === '[data-task-row]' ? displayedRows() : []),
  };
  t.after(() => {
    delete fields['#app'];
    page.root = null;
  });

  render();
  assert.deepEqual(
    displayedRows().map(row => row.dataset.taskRow),
    filtered ? ['t1'] : ['t1', 't2'],
  );
  assert.match(host.innerHTML, filtered ? />1 selected</ : />2 selected</);
}

for (const filtered of [true, false]) {
  const condition = filtered ? 'with an urgent priority filter' : 'without a filter';
  for (const [field, value] of [
    ['status', 'done'],
    ['assignee', 'm2'],
    ['priority', 'high'],
  ]) {
    test(`bulk ${field} updates only displayed selected rows ${condition}`, t => {
      setup(t, filtered);
      const [first, second] = S.data.tasks;
      const original = second[field];
      app.A.bulkSet({ dataset: { f: field, v: value } });
      assert.equal(first[field], value);
      assert.equal(second[field], filtered ? original : value);
      assert.deepEqual([...S.ui.sel], ['t1', 't2']);
    });
  }

  test(`bulk delete confirms and removes only displayed selected rows ${condition}`, t => {
    setup(t, filtered);
    app.A.bulkDelete();
    const { title, ok } = S.ui.modals.at(-1);
    app.A.confirmOk();
    const count = filtered ? '1 task' : '2 tasks';
    assert.deepEqual(
      { title, ok, remaining: S.data.tasks.map(row => row.id) },
      {
        title: `Delete ${count}?`,
        ok: `Delete ${count}`,
        remaining: filtered ? ['t2'] : [],
      },
    );
    assert.deepEqual([...S.ui.sel], filtered ? ['t2'] : []);
  });
}
