/* ---------- the closed store ----------
   Tasks closed (done or cancelled) more than a cutoff ago leave the synced state for closed.json beside it, with
   their comments, so the state every tab loads and saves stays small. Archived tasks stay: the Archive page lists
   them. A write to a stored task (reopening it, a comment, ...) brings it back first; reads are answered from the
   store. Nothing here touches files. app.js writes the two files in an order that can leave a task in both after a
   crash but never in neither, and everything here treats a task found in both as a stale store copy. */
import { ApiError } from './tasks.js';
import { validateCommentRecords } from './state.js';
import { plannedInCycle } from '../src/core/cycles.js';
import { restoreRefs } from '../src/core/closed-work.js';

const DAY = 864e5;
const isClosed = t => t.status === 'done' || t.status === 'cancelled';
const sameKey = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

export const emptyClosed = () => ({ tasks: [], comments: [] });

/* closed.json as read back: anything else is refused rather than overwritten, since it may hold the only copy. */
export function checkClosed(store) {
  const ok = store && Array.isArray(store.tasks) && Array.isArray(store.comments) && store.tasks.every(t => t?.id && t.key);
  if (!ok) throw new Error('expected { tasks: [...], comments: [...] }');
  return store;
}

/* Upserts by id, so a copy left in the store by a crash is replaced rather than duplicated. */
function putInStore(store, tasks, comments) {
  const t = new Set(tasks.map(x => x.id));
  const c = new Set(comments.map(x => x.id));
  store.tasks = [...store.tasks.filter(x => !t.has(x.id)), ...structuredClone(tasks)];
  store.comments = [...store.comments.filter(x => !c.has(x.id)), ...structuredClone(comments)];
}

/* Takes the tasks and their comments out of the state. A dependency on one of them is dropped: it is closed, so it
   no longer blocks. An Inbox item about one keeps its project, so the app can still tell which workspace shows it. */
function takeOut(data, gone) {
  const projectOf = new Map(data.tasks.filter(t => gone.has(t.id)).map(t => [t.id, t.project]));
  for (const n of data.notifs || []) if (projectOf.has(n.task) && n.project == null) n.project = projectOf.get(n.task);
  data.tasks = data.tasks.filter(t => !gone.has(t.id));
  data.comments = (data.comments || []).filter(c => !gone.has(c.task));
  dropDeps(data, gone);
}
function dropDeps(data, gone) {
  for (const t of data.tasks) if (t.deps?.some(d => gone.has(d))) t.deps = t.deps.filter(d => !gone.has(d));
}

/* Moves tasks closed more than `days` before `now` (by closedAt) into the store. Returns their keys. */
export function moveClosed(data, store, now, days) {
  const cutoff = now - days * DAY;
  const out = data.tasks.filter(t => isClosed(t) && !t.archived && t.closedAt != null && t.closedAt < cutoff);
  if (!out.length) return [];
  const gone = new Set(out.map(t => t.id));
  putInStore(
    store,
    out,
    (data.comments || []).filter(c => gone.has(c.task)),
  );
  takeOut(data, gone);
  return out.map(t => t.key);
}

export function findStored(store, key) {
  return store.tasks.find(t => sameKey(t.key, key)) || null;
}

/* The state with a stored task and its comments added, for answering a read of `key`; the state itself when the
   key is still in it or nowhere. */
export function withStored(data, store, key) {
  if (data.tasks.some(t => sameKey(t.key, key))) return data;
  const t = findStored(store, key);
  if (!t) return data;
  return { ...data, tasks: [...data.tasks, t], comments: [...(data.comments || []), ...store.comments.filter(c => c.task === t.id)] };
}

/* Puts a stored task back into the state with its comments, for a write to it. A member or priority level removed
   while it was out is cleared (as removing them does to tasks in the state), and dependencies on tasks that are
   gone are dropped. The caller removes it from the store once the state is written (dropStored). */
export function bringBack(data, store, stored) {
  if (!data.projects.some(p => p.id === stored.project)) throw new ApiError(409, `${stored.key} cannot come back: its project is gone`);
  if (data.tasks.some(t => sameKey(t.key, stored.key))) throw new ApiError(409, `${stored.key} cannot come back: another task has that key`);
  const t = restoreRefs(data, structuredClone(stored));
  data.tasks.push(t);
  const have = new Set((data.comments || []).map(c => c.id));
  (data.comments ??= []).push(...structuredClone(store.comments.filter(c => c.task === t.id && !have.has(c.id))));
  return t;
}

export function dropStored(store, ids) {
  const gone = new Set(ids);
  store.tasks = store.tasks.filter(t => !gone.has(t.id));
  store.comments = store.comments.filter(c => !gone.has(c.task));
}

/* A whole-state save (PUT /api/state) from a tab that may still hold tasks moved out since it loaded. A task in both
   the save and the store: if it is still closed, the save's version and any comment the tab added go to the store
   and it leaves the save; if the tab reopened it, it stays in the save with its stored comments, and its id is
   returned for the caller to drop from the store once the state is written. Comments on tasks already absent
   from the save still go to the store. Dependencies on tasks that stay in the store are dropped. */
export function reconcileSave(data, store) {
  const stored = new Set(store.tasks.map(t => t.id));
  const held = data.tasks.filter(t => stored.has(t.id));
  const reopened = new Set(held.filter(t => !isClosed(t)).map(t => t.id));
  const closed = held.filter(isClosed);
  const gone = new Set([...stored].filter(id => !reopened.has(id)));
  const comments = gone.size ? (data.comments || []).filter(c => gone.has(c.task)) : [];
  if (closed.length || comments.length) {
    if (comments.length) validateCommentRecords(data.comments);
    putInStore(store, closed, comments);
    takeOut(data, gone);
  } else {
    dropDeps(data, gone);
  }
  if (reopened.size) {
    const have = new Set((data.comments || []).map(c => c.id));
    (data.comments ??= []).push(...structuredClone(store.comments.filter(c => reopened.has(c.task) && !have.has(c.id))));
  }
  return [...reopened];
}

/* Moved tasks for GET /api/closed: in a project (id or key) and matching `q` (title, key or description), newest
   closed first, at most `limit` unless filtering by cycle, with how many matched. A list leaves out descriptions; GET /api/closed/KEY has them. */
export function searchStored(store, data, { project, q, cycle, limit = 50 } = {}) {
  const p = project ? data.projects.find(x => x.id === project || sameKey(x.key, project)) : null;
  const text = (q || '').trim().toLowerCase();
  const has = s => (s || '').toLowerCase().includes(text);
  const found = store.tasks
    .filter(
      t =>
        (!project || t.project === p?.id) &&
        (!cycle || plannedInCycle(t, cycle)) &&
        (!text || has(t.title) || has(t.key) || has((t.desc || '').replace(/<[^>]+>/g, ''))),
    )
    .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  return {
    total: found.length,
    tasks: (cycle ? found : found.slice(0, limit)).map(t => {
      const row = { ...t };
      delete row.desc;
      return row;
    }),
  };
}
