/* Optional personal-server sync. The durable outbox survives offline starts and reloads. */
import { mergeState } from './merge.js';
import { read, readPrefix, remove, replace, write } from './persist.js';

const URL_STATE = '/api/state';
const RETRY_MS = 5000;
const MAX_RETRY_AFTER_MS = 5 * 60 * 1000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const POLL_MS = 5000;
const MAX_MERGES = 3;
/* The whole state runs to megabytes, so reading or saving it over a slow tailnet link takes far longer than the revision check. */
const STATE_TIMEOUT_MS = 30000;
export const SYNC_KEY = 'gr8r.sync.v1';
const OUTBOX = SYNC_KEY + '.pending.';
const tabId = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
let sequence = 0;

let rev = 0;
let busy = false;
let base = null;
let displayedBase = null;
let own = null;
let durableKey = null;
let undurable = false;
let writing = null;
let legacy = null;
let restored = false;
let available = false;
let halted = false;
let retry = null;
let waitingToRetry = false;
let edits = 0;
let polling = false;

function remember() {
  return write(SYNC_KEY, { rev, base, pending: null });
}

function setUndurable(value) {
  if (undurable === value) return;
  undurable = value;
  globalThis.window?.dispatchEvent(new CustomEvent('gr8r:undurable', { detail: value }));
}

async function readPending() {
  if (legacy && !(await read(SYNC_KEY))?.pending) legacy = null;
  // A stage can arrive while IndexedDB is reading. Include the newest local write, even if storage is blocked.
  let entries, current;
  do {
    current = own;
    await writing;
    entries = await readPrefix(OUTBOX);
  } while (current !== own);
  if (current && !current.durable) {
    entries.delete(durableKey);
    entries.set(current.key, current);
  } else if (current && !entries.has(current.key)) {
    own = null; // Another tab already sent it.
  }
  const snapshots = [...entries].filter(([, entry]) => entry?.pending).sort(([a], [b]) => (a < b ? -1 : 1));
  if (legacy) snapshots.unshift([SYNC_KEY, legacy]);
  return snapshots;
}

function fold(snapshots, baseline) {
  let state = baseline;
  const conflicts = [];
  for (const [, entry] of snapshots) {
    if (state === null) state = entry.pending;
    else {
      const merged = mergeState(entry.base ?? undefined, entry.pending, state);
      state = merged.state;
      conflicts.push(...merged.conflicts);
    }
  }
  return { state, conflicts };
}

/* Restore the outbox before reading the server, so a reload cannot replace unsent work. */
export async function initialize(local) {
  const saved = await read(SYNC_KEY);
  if (Number.isInteger(saved?.rev) && saved.rev >= 0) {
    rev = saved.rev;
    base = saved.base ?? null;
    if (saved.pending) legacy = saved;
  }
  const snapshots = await readPending();
  for (const [, entry] of snapshots) {
    if (entry.rev > rev) {
      rev = entry.rev;
      base = entry.serverBase;
    }
  }
  if (snapshots.length) {
    restored = true;
    displayedBase = fold(snapshots, base).state;
    return structuredClone(displayedBase);
  }
  // Without a reachable server or workspace cache, use the last synced baseline.
  const remote = await pull();
  displayedBase = base;
  return remote || local || (base ? structuredClone(base) : null);
}

export const hasPending = () => !!own || restored;
export const needsSeed = () => available && base === null;
export const syncing = () => available && !halted;

function stageSnapshot(pending, baseline) {
  const key = OUTBOX + Date.now() + '.' + tabId + '.' + String(++sequence).padStart(12, '0');
  const snapshot = { key, rev, serverBase: base, base: baseline, pending };
  const entry = { ...snapshot, durable: false };
  own = entry;
  const save = async () => {
    entry.durable = await replace(key, snapshot, durableKey);
    if (entry.durable) durableKey = key;
    if (!entry.durable || own === entry) setUndurable(!entry.durable);
  };
  // Start the first write immediately. Serialize subsequent replacements while IndexedDB commits.
  const queued = writing ? writing.then(save) : save();
  writing = queued;
  queued.then(() => {
    if (writing === queued) writing = null;
  });
}

/* Stage before the network debounce so closing the tab preserves the last edit. */
export function stage(state) {
  edits++;
  stageSnapshot(structuredClone(state), displayedBase);
}

async function latest() {
  const r = await fetch(URL_STATE, { cache: 'no-store', signal: AbortSignal.timeout(STATE_TIMEOUT_MS) });
  if (r.status === 404) return { rev: 0, state: null };
  if (!r.ok) throw new Error(`sync failed: ${r.status}`);
  return r.json();
}

export async function pull(isCurrent = () => true) {
  try {
    const j = await latest();
    if (!isCurrent()) return null;
    available = true;
    rev = j.rev;
    base = displayedBase = structuredClone(j.state);
    remember();
    return j.state;
  } catch {
    available = false;
    return null;
  }
}

/* Polling also reconnects a tab opened while the server was unavailable. */
export function watchRemote(apply, idle) {
  setInterval(async () => {
    if (halted || busy || polling || document.hidden || !idle()) return;
    const generation = edits;
    const isCurrent = () => !halted && !busy && !hasPending() && edits === generation && !document.hidden && idle();
    polling = true;
    try {
      if ((await push()) || !isCurrent()) return;
      const r = await fetch('/api/rev', { cache: 'no-store', signal: AbortSignal.timeout(3000) });
      if (!r.ok || (await r.json()).rev === rev || !isCurrent()) return;
      const state = await pull(isCurrent);
      if (state) apply(state);
    } catch {
      available = false;
    } finally {
      polling = false;
    }
  }, POLL_MS);
}

// Older servers omit closedTotals. An explicit null means the server has no moved work left to count.
function withClosedTotals(state, totals) {
  if (totals === undefined || JSON.stringify(state.data.closedTotals) === JSON.stringify(totals ?? undefined)) return state;
  const data = { ...state.data };
  if (totals === null) delete data.closedTotals;
  else data.closedTotals = totals;
  return { ...state, data };
}

function retryDelay(response) {
  const header = response.headers?.get('Retry-After')?.trim();
  if (!header) return RETRY_MS;
  if (/^\d+$/.test(header)) {
    const delay = Number(header) * 1000;
    return Number.isSafeInteger(delay) ? Math.min(delay, MAX_RETRY_AFTER_MS) : RETRY_MS;
  }
  // Date.parse also accepts values such as "1.5". Require an HTTP-date shape first.
  const httpDate = /^(?:[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]+, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT)$/;
  const asctime = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/;
  const utcDate = asctime.test(header) ? header + ' GMT' : header;
  const date = httpDate.test(header) || utcDate !== header ? Date.parse(utcDate) : NaN;
  return Number.isFinite(date) ? Math.min(Math.max(0, date - Date.now()), MAX_RETRY_AFTER_MS) : RETRY_MS;
}

function scheduleRetry(delay) {
  available = false;
  const wait = Math.min(delay, MAX_TIMER_MS);
  retry = setTimeout(() => {
    if (delay > wait) return scheduleRetry(delay - wait);
    waitingToRetry = false;
    return push();
  }, wait);
  retry?.unref?.();
}

/* Other writers lose no unrelated fields: each snapshot is merged against its own baseline. */
export async function push(state) {
  if (state !== undefined) stage(state);
  if (halted || busy || waitingToRetry) return;
  clearTimeout(retry);
  busy = true;
  let attempted = false;
  let merges = 0;
  let merged = false;
  const savedKeys = new Set();
  try {
    for (;;) {
      const snapshots = (await readPending()).filter(([key]) => !savedKeys.has(key));
      if (!snapshots.length) {
        restored = false;
        if (merged) {
          displayedBase = base;
          window.dispatchEvent(new CustomEvent('gr8r:merged', { detail: { state: structuredClone(base), conflicts: [] } }));
        }
        return attempted;
      }
      attempted = true;
      const sentOwn = snapshots.find(([key]) => key === own?.key)?.[1];
      // The memory snapshot supersedes the last stored version even when replacement failed.
      const supersededKey = sentOwn && sentOwn.key !== durableKey ? durableKey : null;
      const result = fold(snapshots, base);
      const sent = result.state;
      const r = await fetch(URL_STATE, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ baseRev: rev, state: sent }),
        signal: AbortSignal.timeout(STATE_TIMEOUT_MS),
      });
      if (r.status === 409) {
        if (merges++ >= MAX_MERGES) {
          halted = true;
          window.dispatchEvent(new Event('gr8r:conflict'));
          return true;
        }
        const now = await latest();
        rev = now.rev;
        base = now.state;
        available = true;
        merged = true;
        continue;
      }
      if (r.status === 408 || r.status === 429) {
        waitingToRetry = true;
        scheduleRetry(retryDelay(r));
        return true;
      }
      if (r.status >= 400 && r.status < 500) {
        halted = true;
        const body = await r.json().catch(() => null);
        const error = body?.error || r.statusText || `HTTP ${r.status}`;
        window.dispatchEvent(new CustomEvent('gr8r:rejected', { detail: { status: r.status, error } }));
        return true;
      }
      if (!r.ok) throw new Error(`sync failed: ${r.status}`);

      const saved = await r.json();
      rev = saved.rev;
      base = withClosedTotals(sent, saved.closedTotals);
      available = true;
      merged ||= base !== sent || snapshots.some(([key]) => key !== sentOwn?.key);
      let shown = base;
      if (own && own.key === sentOwn?.key) {
        own = null;
        setUndurable(false);
      } else if (own) {
        // A newer edit can undo a field in the just-saved snapshot. Keep those edits when adopting the result.
        shown = withClosedTotals(mergeState(sentOwn?.pending ?? own.base ?? undefined, sent, own.pending).state, saved.closedTotals);
        stageSnapshot(shown, base);
        merged = true;
      }
      displayedBase = base;
      if (merged) {
        window.dispatchEvent(new CustomEvent('gr8r:merged', { detail: { state: structuredClone(shown), conflicts: result.conflicts } }));
        merged = false;
      }
      // For controls that show whether their change has reached the server (the runner pause in Settings).
      window.dispatchEvent(new Event('gr8r:saved'));
      const keys = snapshots.map(([key]) => key);
      if (supersededKey) keys.push(supersededKey);
      for (const key of keys) savedKeys.add(key);
      if (savedKeys.has(SYNC_KEY)) legacy = null;
      await remember();
      await remove(keys.filter(key => key !== SYNC_KEY));
    }
  } catch {
    scheduleRetry(RETRY_MS);
    return attempted;
  } finally {
    busy = false;
  }
}
