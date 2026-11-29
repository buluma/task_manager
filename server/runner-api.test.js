import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';

const NOW = new Date(2026, 10, 29, 21, 0, 0);
const fixture = () => ({
  data: {
    me: 'm1',
    members: [
      { id: 'm1', name: 'Me', role: 'Owner' },
      { id: 'agent-runner', name: 'Runner', role: 'Agent', agent: true },
    ],
    projects: [{ id: 'p1', key: 'GR', seq: 0, name: 'Tasks', status: 'active' }],
    tasks: [],
    activity: [],
    comments: [],
    notifs: [],
  },
  prefs: { weekStart: 1 },
});

let dir, server, base, dataFile;
const start = async () => {
  server = createApp({ dataFile, distDir: dir, now: () => NOW, token: 'test' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
};
const stop = () => new Promise(r => server.close(r));
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr8r-'));
  dataFile = path.join(dir, 'state.json');
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state: fixture() }));
  await start();
});
afterEach(async () => {
  await stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

const call = async (method, body, { agent, token = 'test' } = {}) => {
  const headers = {
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(body ? { 'content-type': 'application/json' } : {}),
    ...(agent ? { 'x-gr8r-agent': agent } : {}),
  };
  const r = await fetch(`${base}/api/runner`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const stored = () => JSON.parse(fs.readFileSync(dataFile, 'utf8'));

test('a workspace with no pause setting reports running and needs the token', async () => {
  assert.deepEqual(await call('GET'), { status: 200, body: { runner: { status: 'running' } } });
  assert.equal((await call('GET', undefined, { token: null })).status, 401);
  assert.equal((await call('PATCH', { paused: true }, { token: null })).status, 401);
});

test('pausing is saved once, survives a restart, and the runner report confirms it', async () => {
  const at = NOW.getTime();
  const paused = await call('PATCH', { paused: true });
  assert.deepEqual(paused, { status: 200, body: { runner: { paused: true, pausedAt: at, pausedBy: 'm1', status: 'pausing' } } });
  assert.equal(stored().rev, 2);
  assert.equal((await call('PATCH', { paused: true })).status, 200);
  assert.equal(stored().rev, 2, 'a repeated pause saves nothing');

  const reported = await call('PATCH', { state: 'paused' }, { agent: 'Runner' });
  assert.equal(reported.body.runner.status, 'paused');
  assert.equal(stored().rev, 3);
  await call('PATCH', { state: 'paused' }, { agent: 'Runner' });
  assert.equal(stored().rev, 3, 'a repeated report saves nothing');

  await stop();
  await start();
  assert.deepEqual((await call('GET')).body.runner, { paused: true, pausedAt: at, pausedBy: 'm1', state: 'paused', reportedAt: at, status: 'paused' });

  const resumed = await call('PATCH', { paused: false }, { agent: 'Runner' });
  assert.equal(resumed.body.runner.status, 'resuming');
  assert.equal(resumed.body.runner.pausedBy, 'agent-runner');
  assert.equal((await call('PATCH', { state: 'running' }, { agent: 'Runner' })).body.runner.status, 'running');
});

test('bad runner requests are rejected without saving', async () => {
  for (const [body, error] of [
    [{}, /send paused or state/],
    [{ paused: 'yes' }, /paused must be true or false/],
    [{ state: 'pausing' }, /state must be one of: running, paused/],
    [{ paused: true, extra: 1 }, /unknown runner field: extra/],
    [[true], /runner must be an object/],
  ]) {
    const r = await call('PATCH', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.body.error, error);
  }
  assert.equal((await call('POST', { paused: true })).status, 405);
  assert.equal(stored().rev, 1);
});
