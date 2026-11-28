import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';

/* The server applies the history retention (src/core/history.js) on every write, from the app and from the API. */
const NOW = new Date(2026, 10, 28, 12, 0, 0);
const DAY = 864e5;
const ago = days => NOW.getTime() - days * DAY;
const fixture = () => ({
  data: {
    me: 'm1',
    members: [{ id: 'm1', name: 'Me', role: 'Owner' }],
    projects: [{ id: 'p1', key: 'GR', seq: 1, name: 'Tasks', status: 'active' }],
    tasks: [{ id: 't-old', key: 'GR-1', project: 'p1', title: 'old', status: 'done', created: ago(400), updated: ago(400) }],
    comments: [{ id: 'c-old', task: 't-old', by: 'm1', at: ago(400), text: 'kept' }],
    activity: [
      { id: 'a-new', by: 'm1', verb: 'created', task: null, project: 'p1', at: ago(1), extra: '' },
      { id: 'a-old', by: 'm1', verb: 'created', task: null, project: 'p1', at: ago(200), extra: '' },
    ],
    notifs: [
      { id: 'n-read-old', type: 'update', by: 'm1', text: 'x', snippet: '', at: ago(60), read: true },
      { id: 'n-unread-old', type: 'update', by: 'm1', text: 'x', snippet: '', at: ago(60), read: false },
    ],
  },
  prefs: { weekStart: 1 },
});

let dir, server, base, dataFile;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr8r-'));
  dataFile = path.join(dir, 'state.json');
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state: fixture() }));
  server = createApp({ dataFile, distDir: dir, now: () => NOW });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => {
  await new Promise(r => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

const stored = () => JSON.parse(fs.readFileSync(dataFile, 'utf8')).state.data;
const ids = list => list.map(x => x.id).sort();

test('an API write drops old activity and old read notifications, and keeps comments', async () => {
  const r = await fetch(`${base}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'new' }) });
  assert.equal(r.status, 201, await r.clone().text());
  const d = stored();
  assert.ok(!d.activity.some(a => a.id === 'a-old'));
  assert.ok(d.activity.some(a => a.id === 'a-new'));
  assert.deepEqual(ids(d.notifs), ['n-unread-old']);
  assert.deepEqual(ids(d.comments), ['c-old']);
});

test('a save from the app is pruned the same way', async () => {
  const r = await fetch(`${base}/api/state`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ baseRev: 1, state: fixture() }),
  });
  assert.equal(r.status, 200);
  const d = stored();
  assert.deepEqual(ids(d.activity), ['a-new']);
  assert.deepEqual(ids(d.notifs), ['n-unread-old']);
  assert.deepEqual(ids(d.comments), ['c-old']);
});

test('a write dates closed tasks from their activity before that activity is pruned', async () => {
  const state = fixture();
  state.data.tasks[0].completedAt = ago(150);
  state.data.activity.push({ id: 'a-closed', by: 'm1', verb: 'completed', task: 't-old', project: 'p1', at: ago(200), extra: '' });
  const r = await fetch(`${base}/api/state`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ baseRev: 1, state }) });
  assert.equal(r.status, 200);
  const d = stored();
  assert.equal(d.tasks[0].closedAt, ago(200));
  assert.ok(!d.activity.some(a => a.id === 'a-closed'), 'the activity it came from is then pruned');
});
