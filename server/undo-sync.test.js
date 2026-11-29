import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.js';
import { listenAll } from './listen.js';
import { app, emptyWorkspace, fields, page } from './app-harness.js';
import * as store from '../src/core/store.js';
import * as sync from '../src/core/sync.js';

const nativeFetch = globalThis.fetch;
const harnessStorage = globalThis.localStorage;
let dir, server;

beforeEach(async () => {
  // Sync scans the durable outbox by key, so this fixture must retain staged writes.
  const entries = new Map();
  globalThis.localStorage = {
    get length() {
      return entries.size;
    },
    key: index => [...entries.keys()][index] ?? null,
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
  dir = mkdtempSync(join(tmpdir(), 'gr8r-undo-'));
  server = createApp({ dataFile: join(dir, 'state.json'), token: 'test-token' });
  await listenAll(server, 0, ['127.0.0.1']);
  const base = `http://127.0.0.1:${server.address().port}`;
  globalThis.fetch = (url, options) => nativeFetch(new URL(url, base), options);
});

afterEach(async () => {
  clearTimeout(store._saveT);
  globalThis.fetch = nativeFetch;
  globalThis.localStorage = harnessStorage;
  delete fields['#toasts'];
  delete page.createElement;
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

async function seed(statuses, firstTask = {}) {
  const data = emptyWorkspace();
  data.projects[0].seq = statuses.length;
  data.tasks = statuses.map((status, i) => ({
    id: `t${i + 1}`,
    key: `GR-${i + 1}`,
    project: 'p1',
    title: 'Old title',
    status,
    ...(i === 0 ? firstTask : {}),
  }));
  assert.equal(await sync.pull(), null);
  await sync.push({ data, prefs: {} });
  await adoptServer();
}

async function adoptServer() {
  const state = await sync.pull();
  assert.ok(state);
  store.adoptState(state);
}

async function renameAndAdopt(key) {
  const res = await fetch(`/api/tasks/${key}`, {
    method: 'PATCH',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Renamed via API' }),
  });
  assert.equal(res.status, 200);
  await adoptServer();
}

// The fixture drives each save itself so the debounced push cannot race the API read.
async function flushSave() {
  clearTimeout(store._saveT);
  await sync.push();
}

test('archive Undo preserves an unrelated API edit already adopted by the tab', async () => {
  await seed(['todo', 'todo']);
  const snap = app.snapshot();
  app.A.archiveTask({ dataset: { id: 't1' } });
  const after = app.snapshot();
  await flushSave();
  await renameAndAdopt('GR-2');
  assert.equal(store.task('t1').archived, true);

  app.restore(snap, after);
  const local = store.S.data.tasks;
  await flushSave();
  const { data } = await sync.pull();
  for (const tasks of [data.tasks, local]) {
    assert.equal(!!tasks.find(t => t.id === 't1').archived, false);
    assert.equal(tasks.find(t => t.id === 't2').title, 'Renamed via API');
  }
});

test('bulk done Undo preserves adopted API edits and later local edits', async () => {
  await seed(['todo', 'todo', 'backlog'], { due: '2026-12-01', recur: 'Weekly' });
  const undoButton = {};
  fields['#toasts'] = { appendChild() {} };
  page.createElement = () => ({
    setAttribute() {},
    querySelector: selector => (selector === '.ta' ? undoButton : {}),
    classList: { add() {} },
    remove() {},
  });
  store.S.ui.pop = { key: 'p:p1' };
  app.A.colDoneAll({ dataset: { id: 'todo' } });
  await flushSave();
  await renameAndAdopt('GR-3');
  assert.deepEqual(
    store.S.data.tasks.map(t => t.status),
    ['done', 'done', 'backlog', 'todo'],
  );
  app.updateTask('t3', { desc: 'Edited in the tab' });

  undoButton.onclick();
  const local = store.S.data.tasks;
  await flushSave();
  const { data } = await sync.pull();
  for (const tasks of [data.tasks, local]) {
    assert.deepEqual(
      tasks.map(t => t.status),
      ['todo', 'todo', 'backlog'],
    );
    assert.equal(tasks[2].title, 'Renamed via API');
    assert.equal(tasks[2].desc, 'Edited in the tab');
  }
});
