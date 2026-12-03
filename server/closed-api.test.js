import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { removeProject } from '../src/core/archive.js';
import { mergeState } from '../src/core/merge.js';

/* The closed store wired into the server: moving, reads and writes of a moved task, and saves from a tab. */
const NOW = new Date(2026, 10, 28, 12, 0, 0);
const DAY = 864e5;
const ago = d => NOW.getTime() - d * DAY;
const IMG = `${'c'.repeat(64)}.png`;
const fixture = () => ({
  data: {
    me: 'm1',
    members: [{ id: 'm1', name: 'Me', role: 'Owner' }],
    projects: [{ id: 'p1', key: 'GR', seq: 2, name: 'Tasks', status: 'active', members: ['m1'] }],
    tasks: [
      {
        id: 't1',
        key: 'GR-1',
        project: 'p1',
        title: 'old',
        status: 'done',
        priority: 'none',
        labels: [],
        subtasks: [],
        deps: [],
        closedAt: ago(40),
        created: ago(50),
        updated: ago(40),
      },
      {
        id: 't2',
        key: 'GR-2',
        project: 'p1',
        title: 'open',
        status: 'todo',
        priority: 'none',
        labels: [],
        subtasks: [],
        deps: ['t1'],
        created: ago(50),
        updated: ago(1),
      },
    ],
    comments: [{ id: 'c1', task: 't1', by: 'm1', at: ago(41), text: `done ![shot](/files/${IMG})` }],
    activity: [],
    notifs: [],
  },
  prefs: { weekStart: 1 },
});

let dir, dataFile, closedFile, server, base, app;
const start = async (opts = {}) => {
  app = createApp({ dataFile, distDir: dir, now: () => NOW, ...opts });
  server = app;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr8r-'));
  dataFile = path.join(dir, 'state.json');
  closedFile = path.join(dir, 'closed.json');
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state: fixture() }));
});
afterEach(async () => {
  if (server?.listening) await new Promise(r => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

const call = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const stored = () => JSON.parse(fs.readFileSync(dataFile, 'utf8'));
const closed = () => JSON.parse(fs.readFileSync(closedFile, 'utf8'));
const ids = l => l.map(x => x.id);

test('moving is off unless closedDays is set', async () => {
  await start();
  assert.deepEqual(app.moveClosedWork(), []);
  assert.equal(fs.existsSync(closedFile), false);
  assert.equal(stored().rev, 1);
});

test('the move job takes old closed tasks and their comments out of the state into closed.json', async () => {
  await start({ closedDays: 30 });
  assert.deepEqual(app.moveClosedWork(), ['GR-1']);
  const s = stored();
  assert.equal(s.rev, 2);
  assert.deepEqual(ids(s.state.data.tasks), ['t2']);
  assert.deepEqual(s.state.data.tasks[0].deps, []);
  assert.deepEqual(s.state.data.comments, []);
  assert.deepEqual(ids(closed().tasks), ['t1']);
  assert.deepEqual(ids(closed().comments), ['c1']);
  assert.deepEqual(app.moveClosedWork(), [], 'nothing left to move, and nothing written');
  assert.equal(stored().rev, 2);
});

test('the move job also takes tasks stored before closedAt existed, dating them first', async () => {
  const state = fixture();
  delete state.data.tasks[0].closedAt;
  state.data.tasks[0].completedAt = ago(45);
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state }));
  await start({ closedDays: 30 });
  assert.deepEqual(app.moveClosedWork(), ['GR-1']);
  assert.equal(closed().tasks[0].closedAt, ago(45));
});

test('reads of a moved task are answered from the store without changing anything', async () => {
  await start({ closedDays: 30 });
  app.moveClosedWork();
  const t = await call('GET', '/api/tasks/GR-1');
  assert.equal(t.status, 200);
  assert.equal(t.body.task.title, 'old');
  const c = await call('GET', '/api/tasks/gr-1/comments');
  assert.equal(c.status, 200);
  assert.deepEqual(ids(c.body.comments), ['c1']);
  assert.equal((await call('GET', '/api/tasks/GR-1/deps')).status, 200);
  assert.equal(stored().rev, 2);
  assert.equal((await call('GET', '/api/tasks/GR-404')).status, 404);
});

test('rejected writes to moved work leave both files and the revision unchanged', async () => {
  const state = fixture();
  state.data.tasks[1].cycle = '2026-11-16';
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state }));
  await start({ closedDays: 30 });
  app.moveClosedWork();
  const before = fs.readFileSync(dataFile, 'utf8');
  const beforeClosed = fs.readFileSync(closedFile, 'utf8');
  const task = '/api/tasks/GR-1';
  for (const [method, url, body, status] of [
    ['PATCH', task, { status: 'invalid' }, 400],
    ['POST', task + '/comments', { text: '' }, 400],
    ['PATCH', task + '/subtasks/missing', { title: 'Edit' }, 404],
    ['POST', task + '/deps', { on: 'GR-404' }, 404],
    ['DELETE', task + '/comments/missing', undefined, 404],
    ['POST', task + '/unknown', {}, 404],
    ['PUT', task, {}, 405],
  ]) {
    assert.equal((await call(method, url, body)).status, status, `${method} ${url}`);
    assert.equal(fs.readFileSync(dataFile, 'utf8'), before);
    assert.equal(fs.readFileSync(closedFile, 'utf8'), beforeClosed);
  }

  const invalidJson = await fetch(base + task, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{' });
  assert.equal(invalidJson.status, 400);
  assert.equal(fs.readFileSync(dataFile, 'utf8'), before);
  assert.equal(fs.readFileSync(closedFile, 'utf8'), beforeClosed);
});

test('a write to a moved task brings it back with its comments first', async () => {
  await start({ closedDays: 30 });
  app.moveClosedWork();
  const r = await call('PATCH', '/api/tasks/GR-1', { status: 'todo' });
  assert.equal(r.status, 200);
  assert.equal(r.body.task.status, 'todo');
  const saved = stored();
  assert.equal(saved.rev, 3);
  const d = saved.state.data;
  assert.ok(d.tasks.some(t => t.id === 't1'));
  assert.deepEqual(ids(d.comments), ['c1']);
  assert.deepEqual(closed().tasks, []);
  assert.deepEqual(closed().comments, []);
  const c = await call('POST', '/api/tasks/GR-1/comments', { text: 'back again' });
  assert.equal(c.status, 201);
});

test('commenting on a moved task that stays closed brings it back; the next move takes it out again', async () => {
  await start({ closedDays: 30 });
  app.moveClosedWork();
  assert.equal((await call('POST', '/api/tasks/GR-1/comments', { text: 'a late note' })).status, 201);
  assert.equal(stored().rev, 3);
  assert.ok(stored().state.data.tasks.some(t => t.id === 't1'));
  assert.deepEqual(app.moveClosedWork(), ['GR-1']);
  assert.deepEqual(
    closed()
      .comments.map(c => c.text)
      .sort(),
    ['a late note', `done ![shot](/files/${IMG})`],
  );
});

test('relinking a PR on moved work restores it without duplicating the comment', async () => {
  const url = 'https://github.com/example/project/pull/1';
  const state = fixture();
  state.data.comments[0].text = `PR: ${url}`;
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state }));
  await start({ closedDays: 30 });
  app.moveClosedWork();

  const first = await call('POST', '/api/tasks/GR-1/pr-link', { url });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { comment: state.data.comments[0], created: false });
  assert.equal(stored().rev, 3);
  assert.deepEqual(stored().state.data.comments, state.data.comments);
  assert.deepEqual(closed(), { tasks: [], comments: [] });

  assert.deepEqual(await call('POST', '/api/tasks/GR-1/pr-link', { url }), first);
  assert.equal(stored().rev, 3);
});

test('a save that still holds a moved task: closed stays in the store, reopened comes back', async () => {
  await start({ closedDays: 30 });
  app.moveClosedWork();
  const save = fixture();
  save.data.tasks[0].title = 'renamed in the tab';
  save.data.comments.push({ id: 'c2', task: 't1', by: 'm1', at: ago(0), text: 'from the tab' });
  let r = await call('PUT', '/api/state', { baseRev: 2, state: save });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(ids(stored().state.data.tasks), ['t2']);
  assert.equal(closed().tasks[0].title, 'renamed in the tab');
  assert.deepEqual(ids(closed().comments).sort(), ['c1', 'c2']);

  const reopen = fixture();
  reopen.data.tasks[0].status = 'todo';
  reopen.data.comments = [];
  r = await call('PUT', '/api/state', { baseRev: 3, state: reopen });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.closedTotals, null);
  const d = stored().state.data;
  assert.ok(d.tasks.some(t => t.id === 't1' && t.status === 'todo'));
  assert.deepEqual(ids(d.comments).sort(), ['c1', 'c2']);
  assert.deepEqual(closed().tasks, []);
});

for (const editTitle of [false, true]) {
  test(editTitle ? 'a merged save keeps a moved task title edit and comment' : 'a merged save keeps a comment on a task removed by the move job', async () => {
    await start({ closedDays: 30 });
    const loaded = await call('GET', '/api/state');
    assert.equal(loaded.status, 200);
    assert.equal(loaded.body.rev, 1);
    assert.deepEqual(app.moveClosedWork(), ['GR-1']);

    const mine = structuredClone(loaded.body.state);
    const comment = { id: 'c2', task: 't1', by: 'm1', at: ago(0), text: 'from the tab' };
    const activity = { id: 'a1', task: 't1', project: 'p1', by: 'm1', at: ago(0), verb: 'commented on', extra: '' };
    mine.data.comments.push(comment);
    mine.data.activity.push(activity);
    if (editTitle) mine.data.tasks.find(t => t.id === 't1').title = 'renamed in the tab';

    const stale = await call('PUT', '/api/state', { baseRev: loaded.body.rev, state: mine });
    assert.equal(stale.status, 409);
    const current = await call('GET', '/api/state');
    assert.equal(current.status, 200);
    assert.equal(current.body.rev, 2);
    const { state } = mergeState(loaded.body.state, mine, current.body.state);
    assert.equal(
      state.data.tasks.some(t => t.id === 't1'),
      editTitle,
    );

    const saved = await call('PUT', '/api/state', { baseRev: current.body.rev, state });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.rev, 3);
    assert.equal(closed().tasks.find(t => t.id === 't1').title, editTitle ? 'renamed in the tab' : 'old');
    assert.deepEqual(
      closed().comments.find(c => c.id === 'c2'),
      comment,
    );
    assert.deepEqual(stored().state.data.comments, []);
    assert.deepEqual(stored().state.data.activity, [activity]);

    state.data.tasks.find(t => t.id === 't2').title = 'another edit from the tab';
    const later = await call('PUT', '/api/state', { baseRev: saved.body.rev, state });
    assert.equal(later.status, 200, JSON.stringify(later.body));
    assert.equal(later.body.rev, 4);
    assert.equal(stored().state.data.tasks.find(t => t.id === 't2').title, 'another edit from the tab');
    assert.deepEqual(
      closed().comments.filter(c => c.id === 'c2'),
      [comment],
    );
  });
}

test('an unknown comment task still rejects the save without writing comments to closed storage', async () => {
  await start({ closedDays: 30 });
  app.moveClosedWork();
  const before = closed();
  const { rev, state } = stored();
  state.data.comments.push({ id: 'c2', task: 't1', text: 'on a moved task' }, { id: 'c3', task: 'unknown', text: 'on an unknown task' });
  const rejected = await call('PUT', '/api/state', { baseRev: rev, state });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error, 'comment.task: unknown task');
  assert.equal(stored().rev, rev);
  assert.deepEqual(closed(), before);
});

test('a save keeping a dependency on a moved task is accepted, without the dependency', async () => {
  await start({ closedDays: 30 });
  app.moveClosedWork();
  const save = fixture();
  save.data.tasks = [save.data.tasks[1]]; // the tab dropped t1 but t2 still depends on it
  save.data.comments = [];
  const r = await call('PUT', '/api/state', { baseRev: 2, state: save });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(stored().state.data.tasks[0].deps, []);
});

test('an unreadable closed.json is never overwritten, and nothing more is moved into it', async () => {
  fs.writeFileSync(closedFile, '{"tasks": [ broken');
  const errors = mock.method(console, 'error', () => {});
  try {
    await start({ closedDays: 30 });
    assert.deepEqual(app.moveClosedWork(), []);
  } finally {
    errors.mock.restore();
  }
  assert.match(errors.mock.calls.map(c => c.arguments.join(' ')).join('\n'), /closed\.json/);
  assert.equal(fs.readFileSync(closedFile, 'utf8'), '{"tasks": [ broken');
  assert.ok(stored().state.data.tasks.some(t => t.id === 't1'));
});

test('an image only a moved comment shows is still in use', async () => {
  fs.mkdirSync(path.join(dir, 'files'));
  fs.writeFileSync(path.join(dir, 'files', IMG), 'x');
  const old = new Date(ago(30));
  fs.utimesSync(path.join(dir, 'files', IMG), old, old);
  await start({ closedDays: 30 });
  app.moveClosedWork();
  const r = await call('GET', '/api/files/unreferenced');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.files, []);
});

test('the state carries the counts of the moved tasks, kept right through moves, writes and saves', async () => {
  await start({ closedDays: 30 });
  app.moveClosedWork();
  const totals = () => stored().state.data.closedTotals;
  assert.deepEqual(totals(), { p1: { done: 1, cancelled: 0, members: {}, cycles: {} } });

  const save = stored().state;
  save.data.closedTotals = { p1: { done: 99, cancelled: 0, members: {}, cycles: {} } }; // a tab's stale or edited copy
  const saved = await call('PUT', '/api/state', { baseRev: 2, state: save });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.closedTotals, totals());
  assert.equal(totals().p1.done, 1, 'the server sets them, whatever a save sends');

  assert.equal((await call('PATCH', '/api/tasks/GR-1', { status: 'todo' })).status, 200);
  assert.equal(totals(), undefined, 'brought back: nothing moved is left to count');
});

test('the app reads moved tasks through the open /api/closed; the CLI lists them with the token', async () => {
  const state = fixture();
  Object.assign(state.data.tasks[0], { cycle: '2026-10-19', past: ['2026-10-05', '2026-10-12'] });
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state }));
  await start({ closedDays: 30, token: 'secret' });
  app.moveClosedWork();
  const get = async (url, auth) => {
    const r = await fetch(base + url, { headers: auth ? { authorization: 'Bearer secret' } : {} });
    return { status: r.status, body: await r.json() };
  };
  const list = await get('/api/closed?project=GR&q=old');
  assert.equal(list.status, 200, 'open, like /api/state');
  assert.deepEqual(
    list.body.tasks.map(t => t.key),
    ['GR-1'],
  );
  assert.equal(list.body.total, 1);
  assert.deepEqual((await get('/api/closed?q=nothing-matches')).body, { total: 0, tasks: [] });
  for (const cycle of ['2026-10-05', '2026-10-12', '2026-10-19']) {
    const found = await get(`/api/closed?cycle=${cycle}`);
    assert.equal(found.status, 200);
    assert.deepEqual(found.body, list.body);
  }
  assert.deepEqual((await get('/api/closed?cycle=2026-10-26')).body, { total: 0, tasks: [] });
  for (const cycle of ['10/05/2026', '2026-10-5', '2026-02-30', 'current']) {
    const bad = await get(`/api/closed?cycle=${encodeURIComponent(cycle)}`);
    assert.equal(bad.status, 400, cycle);
    assert.equal(bad.body.error, 'cycle must be YYYY-MM-DD');
  }
  const one = await get('/api/closed/gr-1');
  assert.equal(one.status, 200);
  assert.equal(one.body.task.key, 'GR-1');
  assert.deepEqual(
    one.body.comments.map(c => c.id),
    ['c1'],
  );
  assert.equal((await get('/api/closed/GR-2')).status, 404, 'a task still in the state is not a moved one');
  assert.equal((await get('/api/tasks?moved=1')).status, 401);
  const cli = await get('/api/tasks?moved=1&status=done', true);
  assert.equal(cli.status, 200);
  assert.deepEqual(
    cli.body.tasks.map(t => t.key),
    ['GR-1'],
  );
  assert.deepEqual((await get('/api/tasks?moved=1&status=cancelled', true)).body.tasks, []);
  assert.equal(stored().rev, 2, 'reads change nothing');
});

async function startWithArchivedProject() {
  const state = fixture();
  const [done, open] = state.data.tasks;
  state.data.projects.push({ ...state.data.projects[0], id: 'p2', key: 'OLD', name: 'Old', seq: 3 });
  state.data.tasks = [
    { ...open, key: 'GR-1', deps: [] },
    { ...open, id: 't3', key: 'OLD-1', project: 'p2', deps: [] },
    { ...open, id: 't4', key: 'OLD-2', project: 'p2', deps: [], archived: true, archivedAt: ago(2) },
    { ...done, key: 'OLD-3', project: 'p2' },
  ];
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state }));
  await start({ closedDays: 30 });
  assert.deepEqual(app.moveClosedWork(), ['OLD-3']);
  assert.equal((await call('DELETE', '/api/projects/OLD')).status, 200);
}

for (const [query, keys] of [
  ['project=OLD', ['OLD-1']],
  ['project=OLD&archived=1', ['OLD-1', 'OLD-2']],
  ['project=OLD&moved=1', ['OLD-3']],
]) {
  test(`listing tasks in an archived project with ?${query}`, async () => {
    await startWithArchivedProject();
    const { status, body } = await call('GET', `/api/tasks?${query}`);
    assert.equal(status, 200, body.error);
    assert.deepEqual(body.tasks.map(task => task.key).sort(), keys);
  });
}

test('task project validation rejects writes into archived projects and reads for unknown projects', async () => {
  await startWithArchivedProject();
  const before = stored();
  assert.deepEqual(await call('POST', '/api/tasks', { title: 'New task', project: 'OLD' }), {
    status: 400,
    body: { error: 'unknown project: OLD' },
  });
  assert.deepEqual(await call('PATCH', '/api/tasks/GR-1', { project: 'OLD' }), {
    status: 400,
    body: { error: 'unknown project: OLD' },
  });
  assert.deepEqual(await call('GET', '/api/tasks?project=NOPE'), {
    status: 400,
    body: { error: 'unknown project: NOPE' },
  });
  assert.deepEqual(stored(), before);
});

for (const via of ['API', 'browser']) {
  test(`a project purge through the ${via} removes only its moved tasks and comments`, async () => {
    const state = fixture();
    state.data.projects.push({ ...state.data.projects[0], id: 'p2', key: 'OT', name: 'Other' });
    state.data.tasks.push({ ...state.data.tasks[0], id: 't3', key: 'OT-1', project: 'p2' });
    state.data.comments.push({ ...state.data.comments[0], id: 'c3', task: 't3' });
    fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state }));
    await start({ closedDays: 30 });
    assert.deepEqual(app.moveClosedWork(), ['GR-1', 'OT-1']);

    assert.equal((await call('DELETE', '/api/projects/GR')).status, 200);
    assert.deepEqual(ids(closed().tasks), ['t1', 't3'], 'archiving preserves moved work');
    assert.deepEqual(ids(closed().comments), ['c1', 'c3']);
    if (via === 'API') {
      assert.equal((await call('DELETE', '/api/projects/GR?purge=1')).status, 200);
    } else {
      const { state, rev } = stored();
      removeProject(
        state.data,
        state.data.projects.find(p => p.id === 'p1'),
      );
      assert.equal((await call('PUT', '/api/state', { baseRev: rev, state })).status, 200);
    }

    assert.deepEqual(ids(closed().tasks), ['t3']);
    assert.deepEqual(ids(closed().comments), ['c3']);
    assert.deepEqual(ids((await call('GET', '/api/closed')).body.tasks), ['t3']);
    assert.equal((await call('GET', '/api/closed/GR-1')).status, 404);
    assert.deepEqual(ids((await call('GET', '/api/closed/OT-1')).body.comments), ['c3']);
    assert.deepEqual(ids((await call('GET', '/api/tasks?moved=1')).body.tasks), ['t3']);
    assert.deepEqual(stored().state.data.closedTotals, { p2: { done: 1, cancelled: 0, members: {}, cycles: {} } });
  });
}

test('a failed workspace write preserves the moved work of the project being purged', async () => {
  await start({ closedDays: 30 });
  app.moveClosedWork();
  assert.equal((await call('DELETE', '/api/projects/GR')).status, 200);
  const before = closed();
  fs.mkdirSync(`${dataFile}.tmp`);
  const errors = mock.method(console, 'error', () => {});
  try {
    assert.equal((await call('DELETE', '/api/projects/GR?purge=1')).status, 500);
  } finally {
    errors.mock.restore();
    fs.rmdirSync(`${dataFile}.tmp`);
  }
  assert.equal(errors.mock.calls.length, 1);
  assert.equal(errors.mock.calls[0].arguments[0].code, 'EISDIR');
  assert.deepEqual(closed(), before);
  assert.equal((await call('GET', '/api/projects/GR')).status, 200);

  assert.equal((await call('DELETE', '/api/projects/GR?purge=1')).status, 200);
  assert.deepEqual(closed(), { tasks: [], comments: [] });
  assert.equal(stored().state.data.closedTotals, undefined);
});
