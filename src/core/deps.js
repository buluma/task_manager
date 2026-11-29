/* ---------- dependency picker ---------- */
import { workspaceOf } from './workspaces.js';

/* Whether `t` waiting for task `onId` would close a cycle: the chain of task ids from `onId` along its dependencies
   back to `t` (`[onId, ..., t.id]`), or null. Cycles already in the data are walked once and do not loop. */
export function depCycle(data, t, onId, tasksById) {
  const seen = new Set();
  const walk = id => {
    if (id === t.id) return [id];
    if (seen.has(id)) return null;
    seen.add(id);
    for (const next of (tasksById ? tasksById.get(id) : data.tasks.find(x => x.id === id))?.deps || []) {
      const rest = walk(next);
      if (rest) return [id, ...rest];
    }
    return null;
  };
  return walk(onId);
}

/* The tasks the "Blocked by" picker offers for `t`: open tasks in any live project of t's workspace that the viewer
   can see (`canSee(project)`), its own project's first, leaving out any that would close a cycle. Tasks it already depends on stay listed wherever they are,
   so a dependency set through the API across workspaces can still be removed. The API itself takes any task. */
export function depCandidates(data, t, canSee) {
  const projOf = id => data.projects.find(p => p.id === id);
  const ws = workspaceOf(projOf(t.project));
  const offered = x => {
    if (x.id === t.id) return false;
    if (t.deps.includes(x.id)) return true;
    const p = projOf(x.project);
    return !x.archived && !!p && !p.archived && workspaceOf(p) === ws && canSee(p) && !depCycle(data, t, x.id);
  };
  const list = data.tasks.filter(offered);
  return [...list.filter(x => x.project === t.project), ...list.filter(x => x.project !== t.project)];
}

/* The tasks waiting for `t` (the other side of their "Blocked by"), in any project, archived ones left out.
   Dependencies are only stored on the waiting task, so this is worked out from the data. */
export const blocking = (data, t) => data.tasks.filter(x => !x.archived && (x.deps || []).includes(t.id));
