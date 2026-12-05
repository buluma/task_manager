import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { createPrStates } from './github.js';
import { normalizeState } from './state.js';

let dir, server, base, dataFile;

async function startServer() {
  server = createApp({ dataFile, distDir: path.join(dir, 'dist') });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
}

async function stopServer() {
  // Several tests leave response bodies unread; Bun's close() waits on those sockets where Node's does not.
  server.closeAllConnections();
  await new Promise(r => server.close(r));
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr8r-'));
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<h1>app</h1>');
  fs.writeFileSync(path.join(dir, 'dist', 'a.js'), 'x');
  dataFile = path.join(dir, 'data', 'state.json');
  await startServer();
});

afterEach(async () => {
  await stopServer();
  fs.rmSync(dir, { recursive: true, force: true });
});

const put = (body, headers = {}) =>
  fetch(`${base}/api/state`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const workspace = tasks =>
  normalizeState({ data: { me: 'm1', members: [{ id: 'm1', name: 'Me' }], projects: [{ id: 'p1', key: 'GR', name: 'Tasks' }], tasks }, prefs: {} });
const state = workspace([{ id: 't1', key: 'GR-1', title: 'Task', status: 'todo', project: 'p1' }]);

test('GET before any save is 404', async () => {
  const r = await fetch(`${base}/api/state`);
  assert.equal(r.status, 404);
});

test('PUT then GET round-trips state and bumps rev', async () => {
  const r1 = await put({ baseRev: 0, state });
  assert.equal(r1.status, 200);
  assert.deepEqual(await r1.json(), { rev: 1, closedTotals: null });
  const r2 = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(r2, { rev: 1, state });
  const r3 = await put({ baseRev: 1, state });
  assert.deepEqual(await r3.json(), { rev: 2, closedTotals: null });
});

test('PUT with a stale baseRev is 409 and leaves data untouched', async () => {
  await put({ baseRev: 0, state });
  const r = await put({ baseRev: 0, state: workspace([]) });
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { rev: 1 });
  assert.deepEqual((await (await fetch(`${base}/api/state`)).json()).state, state);
});

for (const repair of ['REST', 'PUT']) {
  test(`a stored dependency cycle permits unrelated writes and repair through ${repair}`, async () => {
    const legacy = workspace(['A', 'B', 'C'].map((id, i) => ({ id, key: `GR-${i + 1}`, title: id, status: 'todo', project: 'p1' })));
    legacy.data.tasks[0].deps = ['B'];
    legacy.data.tasks[1].deps = ['A'];
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state: legacy }));
    await new Promise(r => server.close(r));
    server = createApp({ dataFile, distDir: path.join(dir, 'dist'), token: 'test' });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
    const headers = { authorization: 'Bearer test', 'content-type': 'application/json' };
    const get = async () => (await fetch(`${base}/api/state`)).json();

    const text = 'Dependency cycle: GR-1 → GR-2 → GR-1';
    const notice = await fetch(`${base}/api/notifications`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'needs', task: 'GR-1', text }),
    });
    assert.equal(notice.status, 201);
    const edited = await get();
    assert.equal(edited.state.data.notifs[0].text, text);
    edited.state.data.tasks[2].title = 'Edited C';
    assert.equal((await put({ baseRev: edited.rev, state: edited.state })).status, 200);

    const saved = await get();
    assert.equal(saved.state.data.tasks[2].title, 'Edited C');
    assert.deepEqual(
      saved.state.data.tasks.map(t => t.deps),
      [['B'], ['A'], []],
    );
    const newCycle = structuredClone(saved);
    newCycle.state.data.tasks[0].deps.push('C');
    newCycle.state.data.tasks[2].deps.push('B');
    const rejected = await put({ baseRev: saved.rev, state: newCycle.state });
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).error, /task\.deps: dependency cycle/);
    assert.deepEqual(await get(), saved);

    if (repair === 'REST') {
      const removed = await fetch(`${base}/api/tasks/GR-1/deps/GR-2`, { method: 'DELETE', headers });
      assert.equal(removed.status, 200);
    } else {
      saved.state.data.tasks[0].deps = [];
      assert.equal((await put({ baseRev: saved.rev, state: saved.state })).status, 200);
    }
    const repaired = await get();
    assert.deepEqual(
      repaired.state.data.tasks.map(t => t.deps),
      [[], ['A'], []],
    );
    assert.doesNotThrow(() => normalizeState(repaired.state));
    repaired.state.data.tasks[0].deps = ['B'];
    assert.equal((await put({ baseRev: repaired.rev, state: repaired.state })).status, 400);
  });
}

test('state survives a restart and the previous revision is kept as a backup', async () => {
  await put({ baseRev: 0, state });
  await put({ baseRev: 1, state: workspace([]) });
  assert.deepEqual(JSON.parse(fs.readFileSync(`${dataFile}.bak`, 'utf8')), { rev: 1, state });
  const again = createApp({ dataFile, distDir: path.join(dir, 'dist') });
  await new Promise(r => again.listen(0, '127.0.0.1', r));
  const body = await (await fetch(`http://127.0.0.1:${again.address().port}/api/state`)).json();
  await new Promise(r => again.close(r));
  assert.equal(body.rev, 2);
});

test('a normal save rotates the primary into the backup without re-reading it', async t => {
  await stopServer();
  const primary = { rev: 1, state };
  fs.mkdirSync(path.dirname(dataFile), { recursive: true });
  fs.writeFileSync(dataFile, JSON.stringify(primary));
  await startServer();

  const readFile = t.mock.method(fs, 'readFileSync');
  assert.equal((await put({ baseRev: primary.rev, state: workspace([]) })).status, 200);
  assert.equal(
    readFile.mock.calls.some(call => call.arguments[0] === dataFile),
    false,
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(`${dataFile}.bak`, 'utf8')), primary);
});

test('a save after a directory sync failure preserves the backup until a write succeeds', async t => {
  assert.equal((await put({ baseRev: 0, state })).status, 200);
  const { fsyncSync } = fs;
  const sync = t.mock.method(fs, 'fsyncSync', fd => {
    if (fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error('injected directory sync failure'), { code: 'EIO' });
    return fsyncSync(fd);
  });
  assert.equal((await put({ baseRev: 1, state: workspace([]) })).status, 500);
  sync.mock.restore();

  const backup = () => JSON.parse(fs.readFileSync(`${dataFile}.bak`, 'utf8'));
  assert.equal((await put({ baseRev: 1, state })).status, 200);
  assert.deepEqual(backup(), { rev: 1, state });
  assert.equal((await put({ baseRev: 2, state: workspace([]) })).status, 200);
  assert.deepEqual(backup(), { rev: 2, state });
});

test('a primary holding a dependency cycle from an older save still rotates into the backup', async () => {
  await stopServer();
  const legacy = workspace(['A', 'B'].map((id, i) => ({ id, key: `GR-${i + 1}`, title: id, status: 'todo', project: 'p1' })));
  legacy.data.tasks[0].deps = ['B'];
  legacy.data.tasks[1].deps = ['A'];
  fs.mkdirSync(path.dirname(dataFile), { recursive: true });
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state: legacy }));
  await startServer();
  const loaded = await (await fetch(`${base}/api/state`)).json();
  loaded.state.data.tasks[0].title = 'Edited A';
  assert.equal((await put({ baseRev: loaded.rev, state: loaded.state })).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(`${dataFile}.bak`, 'utf8')), { rev: 1, state: legacy });
});

async function recoverWorkspace() {
  await stopServer();
  const recovered = workspace([{ ...state.data.tasks[0], title: 'Precious task' }]);
  fs.mkdirSync(path.dirname(dataFile), { recursive: true });
  fs.writeFileSync(dataFile, '{"rev": 7, "state": {"data": {"tas');
  fs.writeFileSync(`${dataFile}.bak`, JSON.stringify({ rev: 6, state: recovered }));
  await startServer();
  const response = await fetch(`${base}/api/state`);
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.deepEqual(saved, { rev: 6, state: recovered });
  return saved;
}

test('the first save after recovery preserves a readable workspace backup', async () => {
  const recovered = await recoverWorkspace();
  const response = await put({ baseRev: recovered.rev, state: recovered.state });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).rev, 7);
  const backup = JSON.parse(fs.readFileSync(`${dataFile}.bak`, 'utf8'));
  assert.ok(backup.rev >= recovered.rev);
  assert.deepEqual(backup.state, recovered.state);
});

test('an interrupted first save after recovery leaves the workspace loadable on restart', async () => {
  const recovered = await recoverWorkspace();
  const { renameSync } = fs;
  let failed = false;
  const rename = mock.method(fs, 'renameSync', (from, to) => {
    if (!failed && to === dataFile) {
      failed = true;
      throw Object.assign(new Error('injected rename failure'), { code: 'EIO' });
    }
    return renameSync(from, to);
  });
  try {
    const response = await put({ baseRev: recovered.rev, state: recovered.state });
    assert.equal(response.status, 500);
    assert.ok(failed);
  } finally {
    rename.mock.restore();
  }
  await stopServer();
  await startServer();
  const response = await fetch(`${base}/api/state`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), recovered);
  const stale = await put({ baseRev: 0, state: recovered.state });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { rev: recovered.rev });
});

test('a save is flushed to disk before it replaces the previous file', async () => {
  const log = [];
  const { fsyncSync, renameSync } = fs;
  mock.method(fs, 'fsyncSync', fd => (log.push('fsync'), fsyncSync(fd)));
  mock.method(fs, 'renameSync', (a, b) => (log.push('rename'), renameSync(a, b)));
  try {
    assert.equal((await put({ baseRev: 0, state })).status, 200);
  } finally {
    mock.restoreAll();
  }
  // The temp file is synced before the rename, and the directory after it so the rename itself survives a crash.
  assert.deepEqual(log, ['fsync', 'rename', 'fsync']);
});

test('rejects malformed JSON, wrong shape, wrong content type, and oversize bodies', async () => {
  assert.equal((await put('{nope')).status, 400);
  assert.equal((await put({ baseRev: 0, state: { nope: 1 } })).status, 400);
  assert.equal((await put({ baseRev: 'x', state })).status, 400);
  assert.equal((await put({ baseRev: 0, state }, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await put({ baseRev: 0, state: { data: { tasks: [], pad: 'x'.repeat(11 * 1024 * 1024) } } })).status, 413);
  assert.equal((await fetch(`${base}/api/state`)).status, 404);
});

test('rejects cross-origin writes', async () => {
  const r = await put({ baseRev: 0, state }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  const same = await put({ baseRev: 0, state }, { origin: base });
  assert.equal(same.status, 200);
});

test('unsupported methods on /api/state are 405', async () => {
  const r = await fetch(`${base}/api/state`, { method: 'DELETE' });
  assert.equal(r.status, 405);
});

test('serves dist files and falls back to index.html, without escaping dist', async () => {
  assert.equal(await (await fetch(`${base}/a.js`)).text(), 'x');
  assert.equal((await fetch(`${base}/a.js`)).headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(await (await fetch(`${base}/`)).text(), '<h1>app</h1>');
  assert.equal(await (await fetch(`${base}/some/route`)).text(), '<h1>app</h1>');
  const sock = await fetch(`${base}/..%2fdata%2fstate.json`);
  assert.equal(await sock.text(), '<h1>app</h1>');
});

test('app pages carry a CSP that only runs scripts from this origin', async () => {
  for (const p of ['/', '/some/route', '/a.js']) {
    const h = (await fetch(`${base}${p}`)).headers;
    const csp = h.get('content-security-policy') || '';
    assert.match(csp, /script-src 'self'(;|$)/, p);
    assert.match(csp, /object-src 'none'/, p);
    assert.match(csp, /frame-ancestors 'none'/, p);
    assert.equal(h.get('x-content-type-options'), 'nosniff', p);
  }
});

test('hashed assets are cached for good, index.html is revalidated', async () => {
  fs.mkdirSync(path.join(dir, 'dist', 'assets'));
  fs.writeFileSync(path.join(dir, 'dist', 'assets', 'main-AbC123.js'), 'y');
  assert.equal((await fetch(`${base}/assets/main-AbC123.js`)).headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal((await fetch(`${base}/`)).headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(`${base}/some/route`)).headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(`${base}/a.js`)).headers.get('cache-control'), 'no-cache');
  // A missing asset falls back to index.html, which must not be cached as if it were the asset.
  assert.equal((await fetch(`${base}/assets/gone-XyZ.js`)).headers.get('cache-control'), 'no-cache');
});

test('GET /api/prs answers, without the token, only for PRs linked in a comment', async () => {
  const asked = [];
  const prStates = async refs => (asked.push(...refs), Object.fromEntries(refs.map(r => [r, 'merged'])));
  const app = createApp({ dataFile, distDir: path.join(dir, 'dist'), token: 'secret', prStates });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${app.address().port}`;
  try {
    assert.equal((await fetch(`${at}/api/prs?ref=a/b%231`)).status, 409);
    const linked = structuredClone(state);
    linked.data.comments = [{ id: 'c1', task: 't1', text: 'PR: https://github.com/a/b/pull/1' }];
    await fetch(`${at}/api/state`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ baseRev: 0, state: linked }) });
    const r = await fetch(`${at}/api/prs?ref=a/b%231&ref=x/private%239`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { prs: { 'a/b#1': 'merged', 'x/private#9': null } });
    assert.deepEqual(asked, ['a/b#1']);
    const many = new URLSearchParams(Array.from({ length: 201 }, (_, i) => ['ref', `a/b#${i}`]));
    assert.equal((await fetch(`${at}/api/prs?${many}`)).status, 400);
    assert.equal((await fetch(`${at}/api/prs`, { method: 'POST' })).status, 405);
  } finally {
    await new Promise(r => app.close(r));
  }
});

test('closeMergedReviews moves Review tasks whose PR merged to Done, once, and tells the Inbox', async () => {
  const states = { 'o/r#1': 'merged', 'o/r#2': 'open', 'o/r#3': 'merged' };
  const asked = [];
  const prStates = async refs => (asked.push(refs), Object.fromEntries(refs.map(r => [r, states[r] ?? null])));
  const app = createApp({ dataFile, distDir: path.join(dir, 'dist'), prStates, now: () => new Date(2026, 9, 22, 9) });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${app.address().port}`;
  const read = async () => (await (await fetch(`${at}/api/state`)).json()).state.data;
  try {
    assert.deepEqual(await app.closeMergedReviews(), []);
    const task = (id, key, status) => ({ id, key, title: key, status, project: 'p1', labels: [], subtasks: [], order: 1, created: 1, updated: 1 });
    const data = {
      me: 'u1',
      members: [{ id: 'u1', name: 'Me' }],
      projects: [{ id: 'p1', key: 'AA', name: 'A' }],
      tasks: [task('t1', 'AA-1', 'review'), task('t2', 'AA-2', 'review'), task('t3', 'AA-3', 'progress')],
      comments: [
        { id: 'c1', task: 't1', at: 1, text: 'PR: https://github.com/o/r/pull/1' },
        { id: 'c2', task: 't2', at: 1, text: 'PR: https://github.com/o/r/pull/2' },
        { id: 'c3', task: 't3', at: 1, text: 'PR: https://github.com/o/r/pull/3' },
      ],
      activity: [],
      notifs: [],
    };
    await fetch(`${at}/api/state`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseRev: 0, state: { data, prefs: {} } }),
    });
    assert.deepEqual(await app.closeMergedReviews(), ['AA-1']);
    let d = await read();
    assert.deepEqual(
      d.tasks.map(t => t.status),
      ['done', 'review', 'progress'],
    );
    assert.equal(d.notifs.length, 1, 'one Inbox item, naming the PR');
    assert.equal(d.notifs[0].task, 't1');
    assert.match(d.notifs[0].snippet, /o\/r#1 merged/);
    const gh = d.members.filter(m => m.agent && m.name === 'GitHub');
    assert.equal(gh.length, 1, 'registered as an agent');
    assert.equal(d.notifs[0].by, gh[0].id);
    assert.deepEqual(
      d.activity.map(a => [a.by, a.task]),
      [[gh[0].id, 't1']],
    );
    assert.deepEqual(asked, [['o/r#1', 'o/r#2']]);
    const rev = (await (await fetch(`${at}/api/rev`)).json()).rev;

    // nothing new merged: no write
    assert.deepEqual(await app.closeMergedReviews(), []);
    assert.equal((await (await fetch(`${at}/api/rev`)).json()).rev, rev);

    // put back in Review by hand, it stays there
    d = await read();
    d.tasks[0].status = 'review';
    await fetch(`${at}/api/state`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseRev: rev, state: { data: d, prefs: {} } }),
    });
    assert.deepEqual(await app.closeMergedReviews(), []);
    assert.equal((await read()).tasks[0].status, 'review');
  } finally {
    await new Promise(r => app.close(r));
  }
});

for (const [scenario, patch] of [
  ['the repo changes', { repo: 'new/b' }],
  ['the repo is cleared', { repo: null }],
  ['the project is archived', { archived: true }],
  ['the project is unchanged', null],
]) {
  test(`syncProjectPrs rechecks routing when ${scenario} during the lookup`, async () => {
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const pr = { ref: 'old/a#7', url: 'https://github.com/old/a/pull/7', title: 'Fix AA-1', body: '', branch: 'aa-1', state: 'merged' };
    await stopServer();
    server = createApp({
      dataFile,
      distDir: path.join(dir, 'dist'),
      prStates: async refs => Object.fromEntries(refs.map(ref => [ref, 'merged'])),
      pulls: async repo => {
        started.resolve(repo);
        return gate.promise;
      },
      token: 'test',
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;

    const initial = workspace([{ id: 't1', key: 'AA-1', title: 'Task', status: 'review', project: 'p1' }]);
    Object.assign(initial.data.projects[0], { key: 'AA', repo: 'old/a' });
    const seeded = await put({ baseRev: 0, state: initial });
    assert.equal(seeded.status, 200, await seeded.text());

    const finder = server.syncProjectPrs();
    try {
      assert.equal(await started.promise, 'old/a');
      if (patch) {
        const response = await fetch(`${base}/api/projects/AA`, {
          method: 'PATCH',
          headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
          body: JSON.stringify(patch),
        });
        assert.equal(response.status, 200);
      }
    } finally {
      gate.resolve([pr]);
      await finder;
    }
    await server.closeMergedReviews();

    const {
      state: { data },
    } = await (await fetch(`${base}/api/state`)).json();
    const seenFile = path.join(path.dirname(dataFile), 'pr-seen.json');
    assert.deepEqual(
      {
        comments: data.comments.map(c => [c.task, c.text]),
        status: data.tasks[0].status,
        seen: fs.existsSync(seenFile) ? JSON.parse(fs.readFileSync(seenFile, 'utf8')).repos['old/a'] : undefined,
      },
      patch
        ? { comments: [], status: 'review', seen: undefined }
        : {
            comments: [['t1', `PR: ${pr.url}`]],
            status: 'done',
            seen: { [pr.ref]: 'merged' },
          },
    );
  });
}

test('syncProjectPrs links PRs that name a task in the project repo, moves a task to Review when its PR opens, and reports a close', async () => {
  let list = [];
  const asked = [];
  const pulls = async repo => {
    asked.push(repo);
    if (repo === 'o/r') return list;
    if (repo === 'o/other') return [{ ref: 'o/other#1', state: 'open', title: 'Unrelated change', body: '', branch: 'unrelated' }];
    return null;
  };
  const app = createApp({ dataFile, distDir: path.join(dir, 'dist'), prStates: async () => ({}), pulls, now: () => new Date(2026, 9, 22, 9) });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${app.address().port}`;
  const read = async () => (await (await fetch(`${at}/api/state`)).json()).state.data;
  const rev = async () => (await (await fetch(`${at}/api/rev`)).json()).rev;
  const pr = (n, state, title, body = '') => ({ ref: `o/r#${n}`, url: `https://github.com/o/r/pull/${n}`, title, body, branch: `b${n}`, state });
  try {
    assert.deepEqual(await app.syncProjectPrs(), []);
    const task = (id, key, status) => ({ id, key, title: key, status, project: 'p1', labels: [], subtasks: [], order: 1, created: 1, updated: 1 });
    const data = {
      me: 'u1',
      members: [{ id: 'u1', name: 'Me' }],
      projects: [
        { id: 'p1', key: 'AA', name: 'A', repo: 'o/r' },
        { id: 'p2', key: 'BB', name: 'B', repo: 'o/gone' },
        { id: 'p3', key: 'CC', name: 'C' },
        { id: 'p4', key: 'DD', name: 'D', repo: 'o/other' },
      ],
      tasks: [task('t1', 'AA-1', 'progress'), task('t2', 'AA-2', 'todo'), task('t3', 'AA-3', 'done'), task('t4', 'AA-4', 'progress')],
      comments: [],
      activity: [],
      notifs: [],
    };
    await fetch(`${at}/api/state`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseRev: 0, state: { data, prefs: {} } }),
    });

    // first look at a repo: link what names a task, move nothing
    list = [pr(1, 'open', 'fix (AA-1)'), pr(2, 'merged', 'old work', 'Implements AA-3.'), pr(5, 'open', 'Unrelated change')];
    assert.deepEqual((await app.syncProjectPrs()).sort(), ['linked AA-1 to o/r#1', 'linked AA-3 to o/r#2']);
    assert.deepEqual(asked.sort(), ['o/gone', 'o/other', 'o/r']);
    let d = await read();
    assert.deepEqual(
      d.comments.map(c => [c.task, c.text]),
      [
        ['t1', 'PR: https://github.com/o/r/pull/1'],
        ['t3', 'PR: https://github.com/o/r/pull/2'],
      ],
    );
    assert.deepEqual(
      d.tasks.map(t => t.status),
      ['progress', 'todo', 'done', 'progress'],
    );
    assert.equal(d.notifs.length, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(dataFile), 'pr-seen.json'), 'utf8')), {
      repos: { 'o/r': { 'o/r#1': 'open', 'o/r#2': 'merged', 'o/r#5': 'open' }, 'o/other': { 'o/other#1': 'open' } },
    });

    // later: #1 closed unmerged, #3 opened for AA-2, #4 opened and merged between two looks for AA-4
    list = [
      pr(1, 'closed', 'fix (AA-1)'),
      pr(3, 'open', 'x', 'Fixes AA-2'),
      pr(4, 'merged', 'AA-4 quick fix'),
      pr(2, 'merged', 'old work', 'Implements AA-3.'),
    ];
    assert.deepEqual((await app.syncProjectPrs()).sort(), [
      'AA-1: o/r#1 closed without merging',
      'AA-2: o/r#3 opened, moved to Review',
      'AA-4: o/r#4 opened, moved to Review',
      'linked AA-2 to o/r#3',
      'linked AA-4 to o/r#4',
    ]);
    d = await read();
    assert.deepEqual(
      d.tasks.map(t => t.status),
      ['progress', 'review', 'done', 'review'],
    );
    assert.deepEqual(
      d.members.filter(m => m.agent).map(m => m.id),
      ['agent-github'],
      'registered once',
    );
    assert.ok(
      [...d.comments, ...d.notifs, ...d.activity].every(x => x.by === 'agent-github'),
      'links, moves and Inbox items are GitHub’s',
    );
    assert.deepEqual(d.notifs.map(n => [n.task, n.text, n.snippet]).sort(), [
      ['t1', 'PR closed without merging', 'o/r#1'],
      ['t2', 'moved to Review', 'o/r#3 opened'],
      ['t4', 'moved to Review', 'o/r#4 opened'],
    ]);

    // nothing new: no write
    const before = await rev();
    assert.deepEqual(await app.syncProjectPrs(), []);
    assert.equal(await rev(), before);
  } finally {
    await new Promise(r => app.close(r));
  }
});

test('syncProjectPrs records PRs from outside the repo but never links, moves or reports them', async () => {
  let list = [];
  const invalidated = [];
  const prStates = Object.assign(async () => ({}), { invalidateIfChanged: (ref, state) => invalidated.push([ref, state]) });
  const app = createApp({ dataFile, distDir: path.join(dir, 'dist'), prStates, pulls: async () => list, now: () => new Date(2026, 9, 22, 9) });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${app.address().port}`;
  const read = async () => (await (await fetch(`${at}/api/state`)).json()).state.data;
  const rev = async () => (await (await fetch(`${at}/api/rev`)).json()).rev;
  const pr = (n, state, title, body = '') => ({ ref: `o/r#${n}`, url: `https://github.com/o/r/pull/${n}`, title, body, branch: `b${n}`, state, outside: true });
  try {
    const task = (id, key, status) => ({ id, key, title: key, status, project: 'p1', labels: [], subtasks: [], order: 1, created: 1, updated: 1 });
    const data = {
      me: 'u1',
      members: [{ id: 'u1', name: 'Me' }],
      projects: [{ id: 'p1', key: 'AA', name: 'A', repo: 'o/r' }],
      tasks: [task('t1', 'AA-1', 'review'), task('t2', 'AA-2', 'todo')],
      // AA-1's PR was linked by hand; an outside PR closing must not report on it.
      comments: [{ id: 'c1', task: 't1', at: 1, text: 'PR: https://github.com/o/r/pull/1' }],
      activity: [],
      notifs: [],
    };
    await fetch(`${at}/api/state`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseRev: 0, state: { data, prefs: {} } }),
    });

    list = [pr(1, 'open', 'fix AA-1'), pr(2, 'merged', 'old', 'Fixes AA-2')];
    assert.deepEqual(await app.syncProjectPrs(), []);
    const before = await rev();
    list = [pr(1, 'closed', 'fix AA-1'), pr(3, 'open', 'AA-2 take over'), pr(4, 'merged', 'x', 'Closes AA-2')];
    assert.deepEqual(await app.syncProjectPrs(), []);
    assert.equal(await rev(), before, 'no write');

    const d = await read();
    assert.deepEqual(
      d.tasks.map(t => t.status),
      ['review', 'todo'],
    );
    assert.deepEqual(
      d.comments.map(c => c.id),
      ['c1'],
    );
    assert.equal(d.notifs.length, 0);
    assert.equal(d.members.length, 1, 'no GitHub agent registered');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(dataFile), 'pr-seen.json'), 'utf8')).repos['o/r'], {
      'o/r#1': 'closed',
      'o/r#3': 'open',
      'o/r#4': 'merged',
    });
    assert.deepEqual(invalidated.at(-3), ['o/r#1', 'closed'], 'a linked outside PR still refreshes its icon');
  } finally {
    await new Promise(r => app.close(r));
  }
});

test('a closed PR that reopens and merges moves its task to Done on the merge tick', async () => {
  const prUrl = 'https://github.com/o/r/pull/1';
  const ref = 'o/r#1';
  const initial = workspace([{ id: 't1', key: 'AA-1', title: 'Task', status: 'review', project: 'p1' }]);
  Object.assign(initial.data.projects[0], { key: 'AA', repo: 'o/r' });
  initial.data.comments = [{ id: 'c1', task: 't1', at: 1, text: `PR: ${prUrl}` }];
  fs.mkdirSync(path.dirname(dataFile), { recursive: true });
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 1, state: initial }));

  let clock = Date.UTC(2026, 10, 20, 9);
  let pr = { state: 'open', merged_at: null };
  let singleCalls = 0;
  const githubFetch = async url => {
    const single = url.endsWith('/pulls/1');
    if (single) singleCalls++;
    const pull = { number: 1, html_url: prUrl, title: 'AA-1 Task', author_association: 'OWNER', ...pr };
    return { ok: true, status: 200, json: async () => (single ? pull : [pull]) };
  };
  const prStates = createPrStates({ fetch: githubFetch, now: () => clock });
  await stopServer();
  server = createApp({ dataFile, distDir: path.join(dir, 'dist'), githubFetch, prStates, now: () => new Date(clock) });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const icon = async () => (await (await fetch(`${base}/api/prs?ref=${encodeURIComponent(ref)}`)).json()).prs[ref];
  const tick = async () => {
    await server.syncProjectPrs();
    await server.closeMergedReviews();
  };

  await tick();
  clock += 10 * 60e3;
  pr = { state: 'closed', merged_at: null };
  await tick();
  assert.equal(await icon(), 'closed');

  clock += 10 * 60e3;
  pr = { state: 'open', merged_at: null };
  await tick();
  const reopenedIcon = await icon();

  clock += 10 * 60e3;
  pr = { state: 'closed', merged_at: new Date(clock).toISOString() };
  await tick();
  const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  assert.equal(persisted.state.data.tasks[0].status, 'done');
  assert.equal(reopenedIcon, 'open');
  assert.equal(await icon(), 'merged');

  const callsAtMerge = singleCalls;
  clock += 24 * 3600e3 - 1;
  assert.equal(await icon(), 'merged');
  assert.equal(singleCalls, callsAtMerge);
});

test('GitHub failing is logged at once, raised in the Inbox once it has lasted 15 minutes, and its end is logged', async t => {
  let reply = { ok: false, status: 401, json: async () => ({ message: 'Bad credentials' }) };
  let clock = new Date(2026, 9, 22, 9, 0).getTime();
  const errors = t.mock.method(console, 'error', () => {});
  const logs = t.mock.method(console, 'log', () => {});
  const app = createApp({ dataFile, distDir: path.join(dir, 'dist'), githubFetch: async () => reply, now: () => new Date(clock) });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${app.address().port}`;
  const inbox = async () => (await (await fetch(`${at}/api/state`)).json()).state.data.notifs;
  const minutes = n => (clock += n * 60e3);
  try {
    const data = {
      me: 'u1',
      members: [{ id: 'u1', name: 'Me' }],
      projects: [{ id: 'p1', key: 'AA', name: 'A', repo: 'o/r' }],
      tasks: [{ id: 't1', key: 'AA-1', title: 'x', status: 'review', project: 'p1', labels: [], subtasks: [], order: 1, created: 1, updated: 1 }],
      comments: [{ id: 'c1', task: 't1', at: 1, text: 'PR: https://github.com/o/r/pull/1' }],
      activity: [],
      notifs: [],
    };
    await fetch(`${at}/api/state`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseRev: 0, state: { data, prefs: {} } }),
    });
    await app.syncProjectPrs();
    await app.closeMergedReviews();
    assert.equal((await inbox()).length, 0, 'a blip is only logged');
    assert.equal(errors.mock.callCount(), 1);
    assert.match(errors.mock.calls[0].arguments[0], /GitHub: 401 Bad credentials/);
    minutes(10);
    await app.syncProjectPrs();
    assert.equal((await inbox()).length, 0);
    minutes(10);
    await app.syncProjectPrs();
    await app.syncProjectPrs();
    let n = await inbox();
    assert.equal(n.length, 1, 'raised once the outage has lasted 15 minutes, and only once');
    assert.equal(n[0].text, 'GitHub is refusing requests');
    assert.match(n[0].snippet, /401 Bad credentials.*GR8R_GITHUB_TOKEN/);
    assert.equal(n[0].task, undefined);
    assert.equal(errors.mock.callCount(), 1, 'logged once per outage');
    reply = { ok: true, status: 200, json: async () => [] };
    await app.syncProjectPrs();
    assert.ok(logs.mock.calls.some(c => /GitHub is answering again/.test(c.arguments[0])));
    reply = { ok: false, status: 503, json: async () => ({}) };
    await app.syncProjectPrs();
    minutes(16);
    await app.syncProjectPrs();
    n = await inbox();
    assert.equal(n.length, 2, 'a new outage raises a new item');
    assert.match(n[1].snippet, /^503/);
  } finally {
    await new Promise(r => app.close(r));
  }
});

test('the merge check remembers the tasks it moved across a restart, beside the PR finder’s record', async () => {
  const prStates = async refs => Object.fromEntries(refs.map(r => [r, 'merged']));
  const start = async () => {
    const app = createApp({ dataFile, distDir: path.join(dir, 'dist'), prStates, pulls: async () => null });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    return app;
  };
  let app = await start();
  const at = () => `http://127.0.0.1:${app.address().port}`;
  const state = async () => (await (await fetch(`${at()}/api/state`)).json()).state;
  try {
    const task = { id: 't1', key: 'AA-1', title: 'x', status: 'review', project: 'p1', labels: [], subtasks: [], order: 1, created: 1, updated: 1 };
    const data = {
      me: 'u1',
      members: [{ id: 'u1', name: 'Me' }],
      projects: [{ id: 'p1', key: 'AA', name: 'A' }],
      tasks: [task],
      comments: [{ id: 'c1', task: 't1', at: 1, text: 'PR: https://github.com/o/r/pull/1' }],
      activity: [],
      notifs: [],
    };
    await fetch(`${at()}/api/state`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseRev: 0, state: { data, prefs: {} } }),
    });
    fs.writeFileSync(path.join(path.dirname(dataFile), 'pr-seen.json'), JSON.stringify({ repos: { 'o/r': { 'o/r#1': 'open' } } }));
    assert.deepEqual(await app.closeMergedReviews(), ['AA-1']);
    // put back in Review by hand, then the server restarts
    const s = await state();
    s.data.tasks[0].status = 'review';
    const rev = (await (await fetch(`${at()}/api/rev`)).json()).rev;
    await fetch(`${at()}/api/state`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ baseRev: rev, state: s }) });
    await new Promise(r => app.close(r));
    app = await start();
    assert.deepEqual(await app.closeMergedReviews(), [], 'not moved again');
    assert.equal((await state()).data.tasks[0].status, 'review');
    const seen = JSON.parse(fs.readFileSync(path.join(path.dirname(dataFile), 'pr-seen.json'), 'utf8'));
    assert.deepEqual(seen, { repos: { 'o/r': { 'o/r#1': 'open' } }, moved: ['t1 o/r#1'] }, 'kept beside the PR finder’s record');
  } finally {
    await new Promise(r => app.close(r));
  }
});

test('invalid workspace data is refused without changing memory, disk or revision', async () => {
  await put({ baseRev: 0, state });
  const disk = fs.readFileSync(dataFile, 'utf8');
  for (const change of [
    s => {
      s.data.tasks = 'bad';
    },
    s => {
      s.data.tasks[0].project = 'missing';
    },
    s => {
      delete s.data.members;
    },
    s => {
      s.data.tasks.push(structuredClone(s.data.tasks[0]));
    },
  ]) {
    const invalid = structuredClone(state);
    change(invalid);
    const result = await put({ baseRev: 1, state: invalid });
    assert.equal(result.status, 400);
    assert.equal(typeof (await result.json()).error, 'string');
    assert.deepEqual(await (await fetch(`${base}/api/state`)).json(), { rev: 1, state });
    assert.equal(fs.readFileSync(dataFile, 'utf8'), disk);
  }
});

test('startup rejects corrupt state shapes and recovers from a valid backup', async () => {
  await put({ baseRev: 0, state });
  await put({ baseRev: 1, state: workspace([]) });
  await new Promise(r => server.close(r));
  fs.writeFileSync(dataFile, JSON.stringify({ rev: 8, state: { data: { tasks: 'bad' } } }));
  const error = mock.method(console, 'error', () => {});
  try {
    server = createApp({ dataFile, distDir: dir });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
    assert.deepEqual(await (await fetch(`${base}/api/state`)).json(), { rev: 1, state });
    assert.match(error.mock.calls[0].arguments[0], /ignoring unreadable/);
  } finally {
    error.mock.restore();
  }
});

test('a failed state write leaves the published revision and state unchanged, and can be retried', async () => {
  await put({ baseRev: 0, state });
  const before = fs.readFileSync(dataFile, 'utf8');
  fs.mkdirSync(`${dataFile}.tmp`); // opening the temporary file must fail
  const error = mock.method(console, 'error', () => {});
  try {
    const next = workspace([{ id: 't2', key: 'GR-2', title: 'Next', status: 'todo', project: 'p1' }]);
    assert.equal((await put({ baseRev: 1, state: next })).status, 500);
    assert.deepEqual(await (await fetch(`${base}/api/state`)).json(), { rev: 1, state });
    assert.equal(fs.readFileSync(dataFile, 'utf8'), before);
    fs.rmdirSync(`${dataFile}.tmp`);
    assert.equal((await put({ baseRev: 1, state: next })).status, 200);
    assert.deepEqual(await (await fetch(`${base}/api/state`)).json(), { rev: 2, state: next });
  } finally {
    error.mock.restore();
  }
});

test('a failed first write does not publish a workspace', async () => {
  fs.mkdirSync(`${dataFile}.tmp`, { recursive: true });
  const error = mock.method(console, 'error', () => {});
  try {
    assert.equal((await put({ baseRev: 0, state })).status, 500);
    assert.equal((await fetch(`${base}/api/state`)).status, 404);
    assert.equal(fs.existsSync(dataFile), false);
  } finally {
    error.mock.restore();
  }
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const upload = (body, headers = {}) => fetch(`${base}/api/files`, { method: 'POST', headers: { 'content-type': 'image/png', ...headers }, body });

test('an uploaded image is stored beside the state by its content and served back from /files/', async () => {
  const r = await upload(PNG);
  assert.equal(r.status, 201);
  const { file } = await r.json();
  assert.match(file.url, /^\/files\/[0-9a-f]{64}\.png$/);
  assert.deepEqual([file.type, file.size], ['image/png', PNG.length]);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'data', file.url)), PNG);
  assert.deepEqual((await (await upload(PNG)).json()).file, file, 'the same bytes give the same file');

  const got = await fetch(base + file.url);
  assert.equal(got.status, 200);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG);
  assert.equal(got.headers.get('content-type'), 'image/png');
  assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(got.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.match(got.headers.get('content-security-policy'), /default-src 'none'/);
  const head = await fetch(base + file.url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('uploads take only png, jpeg, gif or webp, by content, up to 5 MB, from this origin', async () => {
  assert.equal((await upload(PNG, { 'content-type': 'application/json' })).status, 415);
  assert.equal((await upload('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>', { 'content-type': 'image/svg+xml' })).status, 415);
  assert.equal((await upload('not really a png')).status, 415);
  assert.equal((await upload('')).status, 400);
  const big = await upload(Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]));
  assert.equal(big.status, 413);
  assert.match((await big.json()).error, /5 MB/);
  assert.equal((await upload(PNG, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/api/files`)).status, 405);
  assert.equal(fs.existsSync(path.join(dir, 'data', 'files')), false, 'nothing refused is written');
});

test('/files/ serves only stored image names and never anything else on disk', async () => {
  await put({ baseRev: 0, state });
  const { file } = await (await upload(PNG)).json();
  fs.writeFileSync(path.join(dir, 'data', 'files', 'notes.txt'), 'secret');
  for (const p of [
    '/files/notes.txt',
    '/files/..%2fstate.json',
    `/files/${'0'.repeat(64)}.png`,
    `${file.url}/x`,
    file.url.replace('.png', '.svg'),
    '/files/',
  ]) {
    const r = await fetch(base + p);
    assert.equal(r.status, 404, p);
    assert.doesNotMatch(await r.text(), /secret|"rev"/, p);
  }
  assert.equal((await fetch(base + file.url, { method: 'POST' })).status, 405);
});

test('/api/files/unreferenced lists, then deletes, old images that neither the state nor a backup mentions', async () => {
  const files = path.join(dir, 'data', 'files');
  const name = c => `${c.repeat(64)}.png`;
  const old = new Date(Date.now() - 8 * 86400e3);
  await put({ baseRev: 0, state: { ...state, data: { ...state.data, comments: [{ id: 'c1', task: 't1', text: `![x](/files/${name('a')})` }] } } });
  fs.mkdirSync(path.join(dir, 'data', 'backups'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'backups', 'state-1.json'), `{"note":"/files/${name('b')}"}`);
  fs.writeFileSync(`${dataFile}.bak`, `{"note":"/files/${name('c')}"}`);
  fs.mkdirSync(files, { recursive: true });
  for (const c of 'abcde') {
    fs.writeFileSync(path.join(files, name(c)), c);
    if (c !== 'e') fs.utimesSync(path.join(files, name(c)), old, old);
  }
  const list = await fetch(`${base}/api/files/unreferenced`);
  assert.equal(list.status, 200);
  const listed = (await list.json()).files;
  assert.deepEqual(
    listed.map(f => [f.name, f.size]),
    [[name('d'), 1]],
  );
  assert.ok(fs.existsSync(path.join(files, name('d'))), 'listing deletes nothing');
  const del = await fetch(`${base}/api/files/unreferenced`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.deepEqual((await del.json()).files, listed);
  assert.deepEqual(fs.readdirSync(files).sort(), ['a', 'b', 'c', 'e'].map(name), 'referenced, backed-up and new images stay');
  assert.equal((await fetch(`${base}/api/files/unreferenced`, { method: 'POST' })).status, 405);
});

test('project notes API lists legacy notes and saves owner and agent attribution', async () => {
  const initial = structuredClone(state);
  initial.data.members.push({ id: 'agent-codex', name: 'Codex', agent: true });
  const project = initial.data.projects[0];
  const legacy = { id: 'old', title: 'Legacy', body: '', url: '' };
  project.notes = [legacy];
  assert.equal((await put({ baseRev: 0, state: initial })).status, 200);
  const url = base + '/api/projects/gr/notes';
  const post = (body, agent) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(agent ? { 'X-Gr8r-Agent': agent } : {}) },
      body: JSON.stringify(body),
    });
  assert.deepEqual(await (await fetch(url)).json(), { notes: [legacy] });
  const owner = await post({ title: 'Owner note' });
  assert.equal(owner.status, 201);
  const { note: ownerNote } = await owner.json();
  assert.equal(ownerNote.by, 'm1');

  const agent = await post({ title: ' Agent note ', body: 'First line\nSecond line', url: 'https://example.com/spec' }, 'Codex');
  assert.equal(agent.status, 201);
  const { note } = await agent.json();
  assert.ok(note.id);
  assert.deepEqual(note, { id: note.id, title: 'Agent note', body: 'First line\nSecond line', url: 'https://example.com/spec', by: 'agent-codex' });
  for (const body of [{ title: ' ' }, { title: 'Invalid', body: null }, { title: 'Invalid', url: 'javascript:alert(1)' }, { title: 'Spoofed', by: 'm1' }]) {
    assert.equal((await post(body, 'Codex')).status, 400);
  }
  assert.equal((await post({ title: 'Unknown agent' }, 'Unknown')).status, 400);
  assert.equal((await fetch(base + '/api/projects/missing/notes')).status, 404);
  assert.deepEqual(await (await fetch(url)).json(), { notes: [legacy, ownerNote, note] });
  assert.deepEqual(normalizeState(JSON.parse(fs.readFileSync(dataFile, 'utf8')).state).data.projects[0].notes, [legacy, ownerNote, note]);
});

test('concurrent PR link requests return one comment and write once', async () => {
  await put({ baseRev: 0, state });
  const link = url =>
    fetch(`${base}/api/tasks/GR-1/pr-link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    });
  const replies = await Promise.all([link('https://github.com/owner/repo/pull/12'), link('https://github.com/Owner/Repo/pull/12')]);
  assert.deepEqual(replies.map(response => response.status).sort(), [200, 201]);
  const results = await Promise.all(replies.map(response => response.json()));
  assert.equal(results[0].comment.id, results[1].comment.id);
  assert.equal((await link('https://example.com/owner/repo/pull/12')).status, 400);
  const stored = await (await fetch(`${base}/api/state`)).json();
  assert.equal(stored.rev, 2);
  assert.equal(stored.state.data.comments.length, 1);
});
