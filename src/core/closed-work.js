/* ---------- tasks the server moved to closed.json ----------
   Tasks closed long ago live in closed.json on the server (server/closed.js) rather than in the state. The app
   reads them through GET /api/closed and reopens one by putting it back in its state as reopened and saving: the
   server then keeps it and drops it from closed.json. The server brings tasks back the same way for an API write,
   so both repair references the same way here. */
import { changeTask } from './tasks.js';
import { scaleOf } from './priorities.js';

/* A member or priority level removed while the task was out is cleared, as removing them does to tasks in the
   state, and dependencies on tasks no longer in the state are dropped. */
export function restoreRefs(data, t) {
  if (t.assignee != null && !data.members.some(m => m.id === t.assignee)) t.assignee = null;
  if (t.priority !== 'none' && !scaleOf(data).some(p => p.id === t.priority)) t.priority = 'none';
  const live = new Set(data.tasks.map(x => x.id));
  t.deps = (t.deps || []).filter(d => live.has(d));
  return t;
}

/* Puts a moved task (as GET /api/closed/KEY returns it) back into `data` with its comments and reopens it to To
   Do, logged like any status change. Throws an Error with a message for the user when it can't come back. */
export function reopenMoved(data, moved, comments, ctx) {
  const key = moved.key.toLowerCase();
  if (data.tasks.some(t => t.id === moved.id)) throw new Error(`${moved.key} is already back`);
  if (!data.projects.some(p => p.id === moved.project)) throw new Error(`${moved.key} cannot come back: its project is gone`);
  if (data.tasks.some(t => t.key.toLowerCase() === key)) throw new Error(`${moved.key} cannot come back: another task has that key`);
  const t = restoreRefs(data, structuredClone(moved));
  data.tasks.push(t);
  const have = new Set((data.comments || []).map(c => c.id));
  (data.comments ??= []).push(...structuredClone(comments.filter(c => c.task === t.id && !have.has(c.id))));
  changeTask(data, t, { status: 'todo' }, ctx);
  return t;
}
