/* ---------- persist: this browser's copy of the workspace ----------
   The workspace cache (store.js) and sync's baseline and outbox (sync.js) are each a whole copy of the state, which
   runs to megabytes; together they overflow localStorage (about 5 M characters per site, and the writes failed
   silently), so they live in IndexedDB, one record per key. Where there is no IndexedDB (Node, or storage the
   browser blocks) they fall back to localStorage as before, which still holds a small workspace. */
const DB = 'gr8r';
const STORE = 'kv';

let opening = null;
let db = null;

const done = req =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
const committed = tx =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });

function open() {
  if (typeof indexedDB === 'undefined') return null;
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve((db = req.result));
    req.onerror = () => reject(req.error);
  });
  return opening;
}

function legacyRead(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null; // blocked or corrupt: the caller starts without it
  }
}
function legacyWrite(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: keep working in memory */
  }
}

/* IndexedDB clones the value when it is put, so once the database is open the caller can change it straight away;
   until then it is cloned here. Writes are put in the order they are made, so the last one wins. */
function put(handle, key, value) {
  const tx = handle.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).put(value, key);
  return committed(tx);
}

export function write(key, value) {
  if (db) return put(db, key, value).catch(() => {});
  const opened = open();
  if (!opened) return Promise.resolve(legacyWrite(key, value));
  const copy = structuredClone(value);
  return opened.then(
    handle => put(handle, key, copy).catch(() => {}),
    () => legacyWrite(key, copy),
  );
}

/* A copy an older version left in localStorage moves to IndexedDB on first read, and leaves localStorage to free its quota. */
export async function read(key) {
  const opened = open();
  if (!opened) return legacyRead(key);
  let handle;
  try {
    handle = await opened;
    const value = await done(handle.transaction(STORE).objectStore(STORE).get(key));
    if (value !== undefined) return value;
  } catch {
    return legacyRead(key);
  }
  const old = legacyRead(key);
  if (old === null) return null;
  try {
    await put(handle, key, old);
    localStorage.removeItem(key);
  } catch {
    // Not moved: it is still read from localStorage next time.
  }
  return old;
}

/* Replace a snapshot under a fresh key so a concurrent save can only delete the version it read. */
export async function replace(key, value, previous) {
  const opened = open();
  const handle = db || (opened && (await opened.catch(() => null)));
  try {
    if (!handle) {
      localStorage.setItem(key, JSON.stringify(value));
      if (previous) localStorage.removeItem(previous);
    } else {
      const tx = handle.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      store.put(value, key);
      if (previous) store.delete(previous);
      await committed(tx);
    }
    return true;
  } catch {
    return false;
  }
}

export async function readPrefix(prefix) {
  const handle = await open()?.catch(() => null);
  if (handle) {
    try {
      const store = handle.transaction(STORE).objectStore(STORE);
      const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
      const [keys, values] = await Promise.all([done(store.getAllKeys(range)), done(store.getAll(range))]);
      return new Map(keys.map((key, i) => [key, values[i]]));
    } catch {
      return new Map();
    }
  }
  const entries = new Map();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) entries.set(key, legacyRead(key));
    }
  } catch {
    /* storage blocked */
  }
  return entries;
}

export async function remove(keys) {
  if (!keys.length) return;
  const handle = await open()?.catch(() => null);
  try {
    if (!handle) {
      for (const key of keys) localStorage.removeItem(key);
    } else {
      const tx = handle.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const key of keys) store.delete(key);
      await committed(tx);
    }
  } catch {
    /* The entries can be merged again on the next save. */
  }
}
