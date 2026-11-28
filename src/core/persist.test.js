import { test } from 'node:test';
import assert from 'node:assert/strict';

/* Just enough of IndexedDB for persist.js: one database, object stores of out-of-line keys, requests that
   succeed a tick later, and a value cloned when it is put, as the real one does. */
function fakeIndexedDB({ failOpen = false } = {}) {
  const stores = new Map();
  const later = fn => setTimeout(fn, 0);
  const request = (run, tx) => {
    const req = {};
    later(() => {
      try {
        req.result = run();
        req.onsuccess?.({ target: req });
      } catch (error) {
        req.error = error;
        req.onerror?.({ target: req });
        tx?.fail(error);
      }
    });
    return req;
  };
  const db = {
    objectStoreNames: { contains: name => stores.has(name) },
    createObjectStore: name => stores.set(name, new Map()),
    transaction(name) {
      const tx = {
        pending: 0,
        done: false,
        settle() {
          if (!tx.pending && !tx.done) ((tx.done = true), later(() => tx.oncomplete?.()));
        },
        fail(error) {
          tx.done = true;
          tx.error = error;
          later(() => tx.onerror?.());
        },
        objectStore: () => ({
          get: key => track(tx, () => structuredClone(stores.get(name).get(key))),
          put: (value, key) => {
            const copy = structuredClone(value);
            return track(tx, () => stores.get(name).set(key, copy));
          },
        }),
      };
      later(() => tx.settle());
      return tx;
    },
  };
  const track = (tx, run) => {
    tx.pending++;
    return request(() => {
      try {
        return run();
      } finally {
        tx.pending--;
        later(() => tx.settle());
      }
    }, tx);
  };
  return {
    stores,
    open() {
      const req = {};
      later(() => {
        if (failOpen) {
          req.error = new Error('blocked');
          return req.onerror?.({ target: req });
        }
        req.result = db;
        if (!stores.size) req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      });
      return req;
    },
  };
}

function memoryStorage(entries = {}) {
  const values = new Map(Object.entries(entries));
  return { values, getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k) };
}

let n = 0;
const fresh = () => import(`./persist.js?${n++}`);
const setup = ({ idb, storage = memoryStorage() } = {}) => {
  if (idb) globalThis.indexedDB = idb;
  else delete globalThis.indexedDB;
  globalThis.localStorage = storage;
  return storage;
};
const teardown = () => {
  delete globalThis.indexedDB;
  delete globalThis.localStorage;
};

test('a state far larger than localStorage allows is written to IndexedDB and read back', async t => {
  t.after(teardown);
  const storage = setup({ idb: fakeIndexedDB() });
  const persist = await fresh();
  const big = { data: { tasks: [{ id: 't1', desc: 'x'.repeat(6_000_000) }] } };
  await persist.write('gr8r.v2', big);
  assert.deepEqual(await persist.read('gr8r.v2'), big);
  assert.equal(storage.values.size, 0, 'nothing goes to localStorage');
});

test('a write keeps the value as it was when written, not as the caller changes it afterwards', async t => {
  t.after(teardown);
  setup({ idb: fakeIndexedDB() });
  const persist = await fresh();
  const state = { data: { tasks: [{ id: 't1', title: 'one' }] } };
  const first = persist.write('gr8r.v2', state); // before the database has opened
  state.data.tasks[0].title = 'changed after the write';
  await first;
  assert.equal((await persist.read('gr8r.v2')).data.tasks[0].title, 'one');
  state.data.tasks[0].title = 'two';
  const second = persist.write('gr8r.v2', state); // once it is open
  state.data.tasks[0].title = 'changed again';
  await second;
  assert.equal((await persist.read('gr8r.v2')).data.tasks[0].title, 'two');
});

test('writes land in the order they were made', async t => {
  t.after(teardown);
  setup({ idb: fakeIndexedDB() });
  const persist = await fresh();
  const writes = [1, 2, 3, 4].map(rev => persist.write('gr8r.sync.v1', { rev }));
  await Promise.all(writes);
  assert.equal((await persist.read('gr8r.sync.v1')).rev, 4);
});

test('a key still in localStorage moves to IndexedDB on first read and leaves localStorage', async t => {
  t.after(teardown);
  const idb = fakeIndexedDB();
  const saved = { rev: 7, base: { data: { tasks: [] } }, pending: null };
  const storage = setup({ idb, storage: memoryStorage({ 'gr8r.sync.v1': JSON.stringify(saved), 'gr8r.workspace': 'work' }) });
  const persist = await fresh();
  assert.deepEqual(await persist.read('gr8r.sync.v1'), saved);
  assert.equal(storage.getItem('gr8r.sync.v1'), null, 'the old copy is removed to free the quota');
  assert.equal(storage.getItem('gr8r.workspace'), 'work', 'keys persist.js does not own are left alone');
  assert.deepEqual([...idb.stores.values()][0].get('gr8r.sync.v1'), saved);
  assert.deepEqual(await (await fresh()).read('gr8r.sync.v1'), saved, 'a later load finds it in IndexedDB');
});

test('a missing key reads as null', async t => {
  t.after(teardown);
  setup({ idb: fakeIndexedDB() });
  assert.equal(await (await fresh()).read('gr8r.v2'), null);
});

test('without IndexedDB it uses localStorage, writing at once', async t => {
  t.after(teardown);
  const storage = setup();
  const persist = await fresh();
  persist.write('gr8r.v2', { data: { tasks: [] } });
  assert.deepEqual(JSON.parse(storage.getItem('gr8r.v2')), { data: { tasks: [] } }, 'written before any await');
  assert.deepEqual(await persist.read('gr8r.v2'), { data: { tasks: [] } });
});

test('when IndexedDB will not open it falls back to localStorage', async t => {
  t.after(teardown);
  const storage = setup({ idb: fakeIndexedDB({ failOpen: true }) });
  const persist = await fresh();
  await persist.write('gr8r.v2', { data: { tasks: [{ id: 't1' }] } });
  assert.deepEqual(JSON.parse(storage.getItem('gr8r.v2')), { data: { tasks: [{ id: 't1' }] } });
  assert.deepEqual(await persist.read('gr8r.v2'), { data: { tasks: [{ id: 't1' }] } });
});

test('a full or blocked localStorage, or a corrupt entry, is not an error', async t => {
  t.after(teardown);
  setup({
    storage: {
      getItem: () => '{not json',
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {},
    },
  });
  const persist = await fresh();
  await persist.write('gr8r.v2', { data: {} });
  assert.equal(await persist.read('gr8r.v2'), null);
});
