/* Subtasks and dependencies of a task. Changes go through src/core/subtasks.js and tasks.js, as the app's do.
   Dependencies are stored as task ids (as the app does) and spoken as task keys on the API. */
import { addSub, removeSub, renameSub, setSubDone } from '../src/core/subtasks.js';
import { changeTask } from '../src/core/tasks.js';
import { blocking, depCycle } from '../src/core/deps.js';
import { ApiError, bad, changeCtx, findTask } from './tasks.js';

const MAX_TITLE = 500;

const strictBody = (input, allowed) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('body must be a JSON object');
  for (const k of Object.keys(input)) if (!allowed.includes(k)) throw bad(`unknown field: ${k}`);
  return input;
};
const cleanTitle = title => {
  if (typeof title !== 'string' || !title.trim()) throw bad('title must be a non-empty string');
  if (title.trim().length > MAX_TITLE) throw bad(`title must be at most ${MAX_TITLE} characters`);
  return title.trim();
};
const subOf = (t, sid) => {
  const s = (t.subtasks || []).find(x => x.id === sid);
  if (!s) throw new ApiError(404, `no subtask ${sid} on ${t.key}`);
  return s;
};

export function addSubtask(data, key, input, now) {
  const { title } = strictBody(input, ['title']);
  const clean = cleanTitle(title);
  return addSub(data, findTask(data, key), clean, changeCtx(data, now));
}

export function patchSubtask(data, key, sid, input, now) {
  const f = strictBody(input, ['title', 'done']);
  if (!Object.keys(f).length) throw bad('no fields to update');
  const title = 'title' in f ? cleanTitle(f.title) : undefined;
  if ('done' in f && typeof f.done !== 'boolean') throw bad('done must be true or false');
  const t = findTask(data, key);
  const s = subOf(t, sid);
  if (title !== undefined) renameSub(t, s, title, now);
  if ('done' in f) setSubDone(data, t, s, f.done, changeCtx(data, now));
  t.updated = now;
  return s;
}

export function deleteSubtask(data, key, sid, now) {
  const t = findTask(data, key);
  const s = subOf(t, sid);
  removeSub(t, s, now);
  return s;
}

const brief = x => ({ key: x.key, title: x.title, status: x.status });
const depView = (data, t) =>
  (t.deps || [])
    .map(id => data.tasks.find(x => x.id === id))
    .filter(Boolean)
    .map(brief);

/* What the task waits for, and what waits for it. */
export const listDeps = (data, key) => {
  const t = findTask(data, key);
  return { deps: depView(data, t), blocking: blocking(data, t).map(brief) };
};

export function addDep(data, key, input, now) {
  const { on } = strictBody(input, ['on']);
  if (typeof on !== 'string' || !on.trim()) throw bad('on must be the key of the task this one depends on');
  const t = findTask(data, key);
  const other = findTask(data, on);
  if (other.id === t.id) throw bad('a task cannot depend on itself');
  if ((t.deps || []).includes(other.id)) throw bad(`${t.key} already depends on ${other.key}`);
  const cycle = depCycle(data, t, other.id);
  if (cycle) {
    const chain = cycle.map(id => data.tasks.find(x => x.id === id).key).join(' → ');
    throw bad(`${t.key} cannot wait for ${other.key}: ${other.key} already waits for ${t.key} (${chain})`);
  }
  changeTask(data, t, { deps: [...(t.deps || []), other.id] }, changeCtx(data, now));
  return depView(data, t);
}

export function removeDep(data, key, onKey, now) {
  const t = findTask(data, key);
  const other = findTask(data, onKey);
  if (!(t.deps || []).includes(other.id)) throw new ApiError(404, `${t.key} does not depend on ${other.key}`);
  changeTask(data, t, { deps: t.deps.filter(id => id !== other.id) }, changeCtx(data, now));
  return depView(data, t);
}
