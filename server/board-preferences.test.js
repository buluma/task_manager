import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, S, emptyWorkspace } from './app-harness.js';

const { pageProject } = await import('../src/pages/project.js');
const { pageTasks } = await import('../src/pages/tasks.js');
const { viewOf } = await import('../src/shell/view-engine.js');

const titles = ['OPEN_CARD', 'DONE_CARD', 'CANCELLED_CARD'];

function setup() {
  S.data = emptyWorkspace();
  S.data.tasks = ['todo', 'done', 'cancelled'].map((status, index) => ({
    id: `t${index + 1}`,
    key: `GR-${index + 1}`,
    project: 'p1',
    title: titles[index],
    status,
    priority: 'none',
    subtasks: [],
    deps: [],
    labels: [],
    order: 1,
    created: 1,
    updated: 1,
    assignee: 'm1',
  }));
  S.views = {};
  S.ui.params = { id: 'p1', tab: 'board' };
  S.ui.collapsedCols = {};
}

function showCompleted(checked) {
  app.IN.prefToggle({ dataset: { k: 'showDoneBoard' }, checked });
}

function renderProject(mode) {
  S.ui.params.tab = mode;
  return pageProject();
}

function renderTasks(mode) {
  viewOf('tasks').mode = mode;
  return pageTasks();
}

for (const [page, key, render] of [
  ['Project', 'p:p1', renderProject],
  ['Tasks', 'tasks', renderTasks],
]) {
  test(`${page} board honors the completed tasks setting`, () => {
    setup();
    for (const checked of [true, false]) {
      showCompleted(checked);
      const html = render('board');
      const cards = titles.filter(title => html.includes(`aria-label="${title}"`));
      assert.deepEqual(cards, checked ? titles : [titles[0]]);
    }
  });

  for (const [scenario, checked, filter, archived] of [
    ['completed tasks hidden', false, {}, []],
    ['completed tasks shown', true, {}, ['t2', 't3']],
    ['a label filter', true, { filters: [{ f: 'labels', op: 'is', v: ['bug'] }] }, ['t2']],
    ['a search query', true, { q: 'cancelled_card' }, ['t3']],
  ]) {
    test(`${page} board archives only visible cards with ${scenario}`, () => {
      setup();
      S.data.tasks[1].labels = ['bug'];
      showCompleted(checked);
      Object.assign(viewOf(key), filter);
      const html = render('board');
      for (const { id, status, title } of S.data.tasks.filter(t => t.status !== 'todo')) {
        assert.ok(html.includes(`data-ctx="column" data-id="${status}" data-key="${key}"`));
        assert.equal(html.includes(`data-drag-card="${id}"`), archived.includes(id), title);
      }
      for (const status of ['done', 'cancelled']) {
        S.ui.pop = { key };
        app.A.colArchive({ dataset: { id: status } });
      }
      assert.deepEqual(
        S.data.tasks.filter(t => t.archived).map(t => t.id),
        archived,
      );
    });
  }

  test(`${page} list and table are unaffected by the completed tasks setting`, () => {
    setup();
    for (const mode of ['list', 'table']) {
      showCompleted(true);
      const html = render(mode);
      for (const title of titles) assert.ok(html.includes(title), `${title} should appear in ${mode}`);
      showCompleted(false);
      assert.equal(render(mode), html, `${mode} should render identically`);
    }
  });
}
