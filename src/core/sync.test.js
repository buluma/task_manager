import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { setImmediate } from 'node:timers/promises';

/* A stand-in for /api/state with the server's revision rule, and a fresh copy of sync.js per test
   (it keeps its revision in module state). */
globalThis.window = new EventTarget();
let server,
  writes,
  n = 0;
globalThis.fetch = async (url, opt = {}) => {
  const reply = (status, body) => ({ status, ok: status < 300, json: async () => structuredClone(body) });
  if (url !== '/api/state') return reply(404, {});
  if (!opt.method) {
    const r = reply(200, { rev: server.rev, state: server.state });
    server.onGet?.(); // another write lands right after this read
    return r;
  }
  const { baseRev, state } = JSON.parse(opt.body);
  writes++;
  if (baseRev !== server.rev) return reply(409, { rev: server.rev });
  server = { ...server, rev: server.rev + 1, state };
  return reply(200, { rev: server.rev });
};
const fresh = () => import(`./sync.js?${n++}`);
const events = () => {
  const seen = { merged: [], conflict: 0 };
  const onMerged = e => seen.merged.push(e.detail);
  const onConflict = () => seen.conflict++;
  window.addEventListener('gr8r:merged', onMerged);
  window.addEventListener('gr8r:conflict', onConflict);
  seen.stop = () => (window.removeEventListener('gr8r:merged', onMerged), window.removeEventListener('gr8r:conflict', onConflict));
  return seen;
};
const ws = () => ({
  data: {
    projects: [{ id: 'p1', key: 'GR', seq: 2 }],
    tasks: [
      { id: 't1', key: 'GR-1', project: 'p1', status: 'todo', title: 'one' },
      { id: 't2', key: 'GR-2', project: 'p1', status: 'todo', title: 'two' },
    ],
  },
  prefs: {},
});

test('a save that loses the race is merged with the other write instead of dropped', async () => {
  server = { rev: 1, state: ws() };
  writes = 0;
  const sync = await fresh();
  const mine = await sync.pull();
  server.state.data.tasks[1].status = 'done'; // the CLI closes t2
  server.rev = 2;
  mine.data.tasks[0].title = 'one, renamed in the app';
  const seen = events();
  await sync.push(structuredClone(mine));
  seen.stop();
  assert.equal(server.rev, 3);
  assert.equal(writes, 2, 'the 409 triggers a merged PUT');
  assert.equal(server.state.data.tasks[0].title, 'one, renamed in the app');
  assert.equal(server.state.data.tasks[1].status, 'done');
  assert.equal(seen.conflict, 0);
  assert.equal(seen.merged.length, 1, 'the app is handed the merged state to adopt');
  assert.deepEqual(seen.merged[0].conflicts, []);
  assert.deepEqual(seen.merged[0].state, server.state);
  assert.ok(sync.syncing());
});

test('the next save after a merge builds on the merged revision', async () => {
  server = { rev: 1, state: ws() };
  writes = 0;
  const sync = await fresh();
  const mine = await sync.pull();
  server.state.data.tasks[1].status = 'done';
  server.rev = 2;
  mine.data.tasks[0].status = 'progress';
  const seen = events();
  await sync.push(structuredClone(mine));
  const adopted = seen.merged[0].state;
  adopted.data.tasks[0].status = 'review';
  await sync.push(structuredClone(adopted));
  seen.stop();
  assert.equal(server.rev, 4);
  assert.equal(writes, 3, 'one 409, the merged save, then a plain save');
  assert.equal(server.state.data.tasks[1].status, 'done', 'their change is not reverted by the later save');
  assert.equal(server.state.data.tasks[0].status, 'review');
});

test('the same field changed on both sides keeps theirs and says so', async () => {
  server = { rev: 1, state: ws() };
  writes = 0;
  const sync = await fresh();
  const mine = await sync.pull();
  server.state.data.tasks[0].status = 'done';
  server.rev = 2;
  mine.data.tasks[0].status = 'review';
  const seen = events();
  await sync.push(structuredClone(mine));
  seen.stop();
  assert.equal(server.state.data.tasks[0].status, 'done');
  assert.deepEqual(seen.merged[0].conflicts, [['data', 'tasks', 't1', 'status']]);
});

test('a server that keeps moving gets a few merge attempts, then sync stops as before', async () => {
  server = { rev: 1, state: ws() };
  writes = 0;
  const sync = await fresh();
  const mine = await sync.pull();
  server.rev = 2; // someone else saved, and keeps saving every time we look
  server.onGet = () => server.rev++;
  mine.data.tasks[0].title = 'never lands';
  const seen = events();
  await sync.push(structuredClone(mine));
  seen.stop();
  assert.equal(seen.conflict, 1);
  assert.ok(!sync.syncing());
  assert.ok(writes <= 4, `bounded: ${writes} writes`);
  assert.notEqual(server.state.data.tasks[0].title, 'never lands');
});

function memoryStorage() {
  const values = new Map();
  return {
    quota: Infinity,
    get length() {
      return values.size;
    },
    key: i => [...values.keys()][i] ?? null,
    getItem: k => values.get(k) ?? null,
    setItem(k, v) {
      const next = new Map(values).set(k, v);
      const bytes = [...next].reduce((total, [key, value]) => total + Buffer.byteLength(key) + Buffer.byteLength(value), 0);
      if (bytes > this.quota) throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
      values.set(k, v);
    },
    removeItem: k => values.delete(k),
  };
}

function quotaStorage(t) {
  const indexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const originalWindow = globalThis.window;
  const storage = memoryStorage();
  delete globalThis.indexedDB;
  globalThis.localStorage = storage;
  t.after(() => {
    if (indexedDB) Object.defineProperty(globalThis, 'indexedDB', indexedDB);
    delete globalThis.localStorage;
    globalThis.window = originalWindow;
  });
  return storage;
}

function undurableEvents(target) {
  const seen = [];
  target.addEventListener('gr8r:undurable', ({ detail }) => seen.push(detail));
  return seen;
}

test('quota failures warn once and the current tab syncs its newest memory snapshot', async t => {
  const storage = quotaStorage(t);
  const target = (globalThis.window = new EventTarget());
  const seen = undurableEvents(target);
  server = { rev: 1, state: ws() };
  writes = 0;
  const sync = await fresh();
  const mine = await sync.initialize(null);
  mine.data.tasks[0].title = 'stored edit';
  sync.stage(mine);
  await setImmediate();
  assert.deepEqual(seen, []);

  storage.quota = 1;
  mine.data.tasks[0].title = 'memory edit';
  sync.stage(mine);
  await setImmediate();
  assert.deepEqual(seen, [true], 'the failed durable write raises the warning');
  mine.data.tasks[0].title = 'newest memory edit';
  sync.stage(mine);
  await setImmediate();
  assert.deepEqual(seen, [true]);
  assert.equal(sync.hasPending(), true);
  const storedKey = Array.from({ length: storage.length }, (_, i) => storage.key(i)).find(key => key.startsWith(sync.SYNC_KEY + '.pending.'));
  assert.equal(JSON.parse(storage.getItem(storedKey)).pending.data.tasks[0].title, 'stored edit');

  await sync.push();
  assert.equal(server.state.data.tasks[0].title, 'newest memory edit');
  assert.equal(writes, 1, 'the superseded stored snapshot is not sent again');
  assert.equal(storage.getItem(storedKey), null);
  assert.equal(sync.hasPending(), false);
  assert.deepEqual(seen, [true, false]);
});

test('a tab that recovers from quota exhaustion shares its edits with the other tab', async t => {
  const storage = quotaStorage(t);
  const windowA = new EventTarget();
  const windowB = new EventTarget();
  globalThis.window = windowB;
  const seenA = undurableEvents(windowA);
  const seenB = undurableEvents(windowB);
  server = { rev: 1, state: ws() };
  writes = 0;
  const a = await fresh();
  const b = await fresh();
  const first = await a.initialize(null);
  const second = await b.initialize(null);
  second.data.tasks[1].title = 'from tab B';
  b.stage(second);
  await setImmediate();

  globalThis.window = windowA;
  storage.quota = 1;
  first.data.tasks[0].title = 'from tab A';
  a.stage(first);
  await setImmediate();
  assert.deepEqual(seenA, [true]);
  assert.deepEqual(seenB, []);

  storage.quota = Infinity;
  a.stage(first);
  await setImmediate();
  assert.deepEqual(seenA, [true, false], 'a successful local write clears the warning before sync');
  assert.equal(a.hasPending(), true);
  assert.equal(writes, 0);

  globalThis.window = windowB;
  await b.push();
  globalThis.window = windowA;
  await a.push();
  assert.deepEqual(
    server.state.data.tasks.map(task => task.title),
    ['from tab A', 'from tab B'],
  );
  assert.equal(writes, 1);
  assert.equal(a.hasPending(), false);
  assert.equal(b.hasPending(), false);
  assert.deepEqual(seenB, []);
});

test('offline edits from two tabs survive a reload and are saved together', async () => {
  globalThis.localStorage = memoryStorage();
  const originalFetch = globalThis.fetch;
  const titles = state => state.data.tasks.map(t => t.title);
  try {
    server = { rev: 1, state: ws() };
    const a = await fresh();
    const b = await fresh();
    const first = await a.initialize(null);
    const second = await b.initialize(null);
    globalThis.fetch = async () => {
      throw new Error('offline');
    };
    first.data.tasks[0].title = 'from tab A';
    second.data.tasks[1].title = 'from tab B';
    a.stage(first);
    b.stage(second);

    const reloaded = await fresh();
    assert.deepEqual(titles(await reloaded.initialize(null)), ['from tab A', 'from tab B']);
    globalThis.fetch = originalFetch;
    await reloaded.push();
    assert.deepEqual(titles(server.state), ['from tab A', 'from tab B']);
    assert.equal(reloaded.hasPending(), false);
    assert.deepEqual(
      Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)),
      [reloaded.SYNC_KEY],
    );
    assert.equal(JSON.parse(localStorage.getItem(reloaded.SYNC_KEY)).pending, null);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.localStorage;
  }
});

test('a rejected save stays cached across reloads and does not retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.localStorage = memoryStorage();
  t.after(() => delete globalThis.localStorage);
  const fetchState = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'unknown priority' }, { status: 400 }));
  const rejected = [];
  const onRejected = event => rejected.push(event.detail);
  window.addEventListener('gr8r:rejected', onRejected);
  t.after(() => window.removeEventListener('gr8r:rejected', onRejected));

  const sync = await fresh();
  const mine = ws();
  mine.data.tasks[0].priority = 'unknown';
  await sync.push(mine);

  assert.equal(fetchState.mock.calls[0].arguments[0], '/api/state');
  assert.equal(fetchState.mock.calls[0].arguments[1].method, 'PUT');
  assert.equal(sync.hasPending(), true);
  const outboxKeys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(key => key.startsWith(sync.SYNC_KEY + '.pending.'));
  assert.equal(outboxKeys.length, 1);
  assert.deepEqual(JSON.parse(localStorage.getItem(outboxKeys[0])).pending, mine);
  const reloaded = await fresh();
  assert.deepEqual(await reloaded.initialize(null), mine);
  t.mock.timers.tick(5001);
  assert.equal(fetchState.mock.callCount(), 1);
  assert.deepEqual(rejected, [{ status: 400, error: 'unknown priority' }]);
});

test('a rejection without a JSON error uses the HTTP status text', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Forbidden', { status: 403, statusText: 'Forbidden' }));
  const rejected = [];
  const onRejected = event => rejected.push(event.detail);
  window.addEventListener('gr8r:rejected', onRejected);
  t.after(() => window.removeEventListener('gr8r:rejected', onRejected));

  await (await fresh()).push(ws());
  assert.deepEqual(rejected, [{ status: 403, error: 'Forbidden' }]);
});

for (const [name, fail] of [
  [
    'a network error',
    async () => {
      throw new Error('offline');
    },
  ],
  ['a 503 response', async () => new Response(null, { status: 503 })],
]) {
  test(`${name} retries the pending save after five seconds`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const sync = await fresh();
    const mine = ws();
    const fetchState = t.mock.method(globalThis, 'fetch', async () => Response.json({ rev: 1 }));
    fetchState.mock.mockImplementationOnce(fail);

    await sync.push(mine);
    assert.equal(sync.hasPending(), true);
    t.mock.timers.tick(4999);
    assert.equal(fetchState.mock.callCount(), 1);
    t.mock.timers.tick(1);
    await setImmediate();
    assert.equal(fetchState.mock.callCount(), 2);
    assert.deepEqual(JSON.parse(fetchState.mock.calls[1].arguments[1].body).state, mine);
  });
}

for (const [status, retryAfter, delay] of [
  [408, null, 5000],
  [429, '2', 2000],
  [429, 'Wed, 21 Oct 2026 07:28:00 GMT', 12000],
  [429, '30', 30000],
  [429, '86400', 300000],
  [429, 'Wed, 28 Oct 2026 07:27:48 GMT', 300000],
  [429, '1.5', 5000],
]) {
  test(`HTTP ${status} with Retry-After ${retryAfter} retries the queued save`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    globalThis.localStorage = memoryStorage();
    t.after(() => delete globalThis.localStorage);
    t.mock.method(Date, 'now', () => Date.parse('Wed, 21 Oct 2026 07:27:48 GMT'));
    const sync = await fresh();
    const mine = ws();
    const rejected = t.mock.fn();
    window.addEventListener('gr8r:rejected', rejected);
    t.after(() => window.removeEventListener('gr8r:rejected', rejected));
    const fetchState = t.mock.method(globalThis, 'fetch', async () => Response.json({ rev: 1 }));
    fetchState.mock.mockImplementationOnce(
      async () =>
        new Response(null, {
          status,
          headers: retryAfter === null ? {} : { 'Retry-After': retryAfter },
        }),
    );

    await sync.push(mine);
    assert.equal(sync.hasPending(), true);
    assert.equal(localStorage.length, 1);
    assert.equal(rejected.mock.callCount(), 0);
    t.mock.timers.tick(delay - 1);
    await sync.push(); // Polling or another save must not send the queue early.
    assert.equal(fetchState.mock.callCount(), 1);
    t.mock.timers.tick(1);
    await setImmediate();
    assert.equal(fetchState.mock.callCount(), 2);
    assert.deepEqual(JSON.parse(fetchState.mock.calls[1].arguments[1].body).state, mine);
    assert.equal(sync.hasPending(), false);
    assert.equal(localStorage.length, 1);
    assert.equal(localStorage.key(0), sync.SYNC_KEY);
  });
}

test('offline edits survive a reload and merge with server changes using the saved baseline', async () => {
  globalThis.localStorage = memoryStorage();
  const originalFetch = globalThis.fetch;
  const baseline = ws();
  try {
    server = { rev: 1, state: structuredClone(baseline) };
    const first = await fresh();
    await first.initialize(baseline);
    globalThis.fetch = async () => {
      throw new Error('offline');
    };
    const offline = await fresh();
    const mine = await offline.initialize(baseline);
    mine.data.tasks[0].title = 'edited offline';
    offline.stage(mine);
    server.state.data.tasks[1].status = 'done';
    server.rev = 2;
    const reloaded = await fresh();
    const recovered = await reloaded.initialize(baseline);
    assert.equal(recovered.data.tasks[0].title, 'edited offline');
    globalThis.fetch = originalFetch;
    const seen = events();
    try {
      await reloaded.push(recovered);
      assert.equal(server.state.data.tasks[0].title, 'edited offline');
      assert.equal(server.state.data.tasks[1].status, 'done');
      assert.equal(seen.merged.length, 1);
      assert.equal(reloaded.hasPending(), false);
      assert.equal(JSON.parse(localStorage.getItem(reloaded.SYNC_KEY)).pending, null);
    } finally {
      seen.stop();
    }
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.localStorage;
  }
});

test('a tab first opened offline can save when the server returns without a reload', async () => {
  globalThis.localStorage = memoryStorage();
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => {
      throw new Error('offline');
    };
    const sync = await fresh();
    const mine = ws();
    assert.deepEqual(await sync.initialize(mine), mine);
    mine.data.tasks[0].title = 'first offline edit';
    sync.stage(mine);
    assert.equal(sync.hasPending(), true);
    globalThis.fetch = originalFetch;
    server = { rev: 0, state: null };
    await sync.push(mine);
    assert.equal(server.rev, 1);
    assert.equal(server.state.data.tasks[0].title, 'first offline edit');
    assert.ok(sync.syncing());
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.localStorage;
  }
});

const deferred = () => {
  let resolve;
  const promise = new Promise(r => {
    resolve = r;
  });
  return { promise, resolve };
};

for (const editDuringSave of [false, true]) {
  test(editDuringSave ? 'saved closed totals preserve an edit made during the PUT' : 'a save applies the server totals after reopening moved work', async t => {
    server = { rev: 1, state: ws() };
    const moved = { ...server.state.data.tasks.shift(), status: 'done' };
    server.state.data.closedTotals = { p1: { done: 1, cancelled: 0, members: {}, cycles: {} } };
    globalThis.document = { querySelectorAll: () => [] };
    t.after(() => delete globalThis.document);
    const { adoptState, progressOf } = await import('./store.js');
    const sync = await fresh();
    const mine = await sync.pull();
    mine.data.tasks.unshift({ ...moved, status: 'todo' });
    adoptState(mine);
    assert.equal(progressOf('p1'), 33);

    const seen = events();
    t.after(seen.stop);
    const started = deferred();
    const response = deferred();
    const sent = [];
    const originalFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (options?.method !== 'PUT') return originalFetch(url, options);
      sent.push(JSON.parse(options.body).state);
      if (editDuringSave && sent.length === 1) {
        started.resolve();
        await response.promise;
      }
      const saved = await originalFetch(url, options);
      if (!saved.ok) return saved;
      delete server.state.data.closedTotals;
      return Response.json({ rev: server.rev, closedTotals: null });
    });

    const saving = sync.push(mine);
    if (editDuringSave) {
      await started.promise;
      mine.data.tasks[1].title = 'edited during the PUT';
      sync.stage(mine);
      response.resolve();
    }
    await saving;

    assert.equal(seen.merged.length, 1);
    adoptState(seen.merged[0].state);
    assert.equal(progressOf('p1'), 0);
    assert.equal(Object.hasOwn(seen.merged[0].state.data, 'closedTotals'), false);
    assert.equal(sync.hasPending(), false);
    assert.equal(sent.length, editDuringSave ? 2 : 1);
    if (editDuringSave) {
      assert.equal(sent[1].data.tasks[1].title, 'edited during the PUT');
      assert.equal(Object.hasOwn(sent[1].data, 'closedTotals'), false);
      assert.equal(seen.merged[0].state.data.tasks[1].title, 'edited during the PUT');
    }
  });
}

test('saving a snapshot leaves a newer version staged by another tab intact', async () => {
  globalThis.localStorage = memoryStorage();
  const originalFetch = globalThis.fetch;
  const started = deferred();
  const response = deferred();
  try {
    server = { rev: 1, state: ws() };
    const a = await fresh();
    const b = await fresh();
    await a.initialize(null);
    const mine = await b.initialize(null);
    mine.data.tasks[0].title = 'first edit';
    b.stage(mine);
    globalThis.fetch = async (url, options) => {
      started.resolve();
      await response.promise;
      return originalFetch(url, options);
    };

    const saving = a.push();
    await started.promise;
    mine.data.tasks[1].title = 'later edit';
    b.stage(mine);
    response.resolve();
    await saving;
    assert.deepEqual(
      server.state.data.tasks.map(t => t.title),
      ['first edit', 'later edit'],
    );
    assert.equal(localStorage.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.localStorage;
  }
});

test('an edit during a remote state read is preserved and still merges against the original baseline', async () => {
  const sync = await fresh();
  server = { rev: 1, state: ws() };
  const mine = await sync.pull();
  server.rev = 2;
  server.state.data.tasks[1].status = 'done';
  const originalFetch = globalThis.fetch;
  const started = deferred(),
    response = deferred();
  let tick,
    applied = 0,
    gets = 0;
  const interval = mock.method(globalThis, 'setInterval', fn => {
    tick = fn;
  });
  globalThis.document = { hidden: false };
  globalThis.fetch = async (url, options) => {
    if (url === '/api/rev') return { ok: true, json: async () => ({ rev: 2 }) };
    if (!options?.method) {
      gets++;
      const snapshot = structuredClone(server);
      started.resolve();
      await response.promise;
      return { ok: true, status: 200, json: async () => snapshot };
    }
    return originalFetch(url, options);
  };
  try {
    sync.watchRemote(
      () => {
        applied++;
      },
      () => true,
    );
    const poll = tick();
    await started.promise;
    await tick();
    assert.equal(gets, 1, 'overlapping poll is skipped');
    mine.data.tasks[0].title = 'local edit during GET';
    sync.stage(mine);
    response.resolve();
    await poll;
    assert.equal(applied, 0);
    globalThis.fetch = originalFetch;
    await sync.push();
    assert.equal(server.state.data.tasks[0].title, 'local edit during GET');
    assert.equal(server.state.data.tasks[1].status, 'done', 'stale read did not advance the merge baseline');
  } finally {
    interval.mock.restore();
    globalThis.fetch = originalFetch;
    delete globalThis.document;
  }
});

test('starting to type while a remote read is in flight defers adoption until idle', async () => {
  const sync = await fresh();
  server = { rev: 1, state: ws() };
  await sync.pull();
  const originalFetch = globalThis.fetch;
  const started = deferred(),
    response = deferred();
  let tick,
    idle = true,
    applied = 0;
  const interval = mock.method(globalThis, 'setInterval', fn => {
    tick = fn;
  });
  globalThis.document = { hidden: false };
  globalThis.fetch = async url => {
    if (url === '/api/rev') return { ok: true, json: async () => ({ rev: 2 }) };
    started.resolve();
    await response.promise;
    return { ok: true, status: 200, json: async () => ({ rev: 2, state: ws() }) };
  };
  try {
    sync.watchRemote(
      () => {
        applied++;
      },
      () => idle,
    );
    const poll = tick();
    await started.promise;
    idle = false;
    response.resolve();
    await poll;
    assert.equal(applied, 0);
    idle = true;
    await tick();
    assert.equal(applied, 1, 'the discarded read did not consume the revision');
  } finally {
    interval.mock.restore();
    globalThis.fetch = originalFetch;
    delete globalThis.document;
  }
});

test('a first offline save without a baseline retains new records when reconnecting to an existing workspace', async () => {
  const sync = await fresh();
  const mine = ws();
  mine.data.tasks = [{ id: 'offline-task', key: 'GR-1', project: 'p1', title: 'new offline task', status: 'todo' }];
  server = { rev: 3, state: ws() };
  const seen = events();
  try {
    await sync.push(mine);
    assert.equal(server.state.data.tasks.length, 3);
    assert.equal(server.state.data.tasks.find(t => t.id === 'offline-task').title, 'new offline task');
    assert.notEqual(server.state.data.tasks.find(t => t.id === 'offline-task').key, 'GR-1');
    assert.equal(server.state.data.tasks.find(t => t.id === 't1').title, 'one');
  } finally {
    seen.stop();
  }
});

test('reading and saving the whole state allow more time than the revision check, since the state runs to megabytes', async () => {
  const originalTimeout = AbortSignal.timeout;
  const waits = [];
  AbortSignal.timeout = ms => (waits.push(ms), originalTimeout.call(AbortSignal, ms));
  try {
    server = { rev: 1, state: ws() };
    const sync = await fresh();
    const mine = await sync.pull();
    mine.data.tasks[0].title = 'saved';
    await sync.push(mine);
    assert.equal(server.rev, 2);
    assert.equal(waits.length, 2);
    for (const ms of waits) assert.ok(ms >= 30000, `a whole-state transfer waits at least 30s, not ${ms}ms`);
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
});

test('a tab that cannot read the server and has no cached workspace opens on its last synced baseline, not an empty one', async () => {
  globalThis.localStorage = memoryStorage();
  const originalFetch = globalThis.fetch;
  try {
    server = { rev: 1, state: ws() };
    await (await fresh()).initialize(null);
    globalThis.fetch = async () => {
      throw new Error('timed out');
    };
    // The workspace cache did not fit in storage, so the only local copy is sync's baseline.
    const sync = await fresh();
    const shown = await sync.initialize(null);
    assert.deepEqual(shown, ws(), 'the last state read from the server is shown');
    globalThis.fetch = originalFetch;
    shown.data.tasks[0].title = 'edited while the server was slow';
    await sync.push(shown);
    assert.equal(server.state.data.tasks.length, 2, 'a save from that tab keeps the workspace');
    assert.equal(server.state.data.tasks[0].title, 'edited while the server was slow');
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.localStorage;
  }
});
