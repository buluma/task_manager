/* ---------- dependency picker ---------- */
import { workspaceOf } from './workspaces.js';

/* The tasks the "Blocked by" picker offers for `t`: open tasks in any live project of t's workspace that the viewer
   can see (`canSee(project)`), its own project's first. Tasks it already depends on stay listed wherever they are,
   so a dependency set through the API across workspaces can still be removed. The API itself takes any task. */
export function depCandidates(data, t, canSee) {
  const projOf = id => data.projects.find(p => p.id === id);
  const ws = workspaceOf(projOf(t.project));
  const offered = x => {
    if (x.id === t.id) return false;
    if (t.deps.includes(x.id)) return true;
    const p = projOf(x.project);
    return !x.archived && !!p && !p.archived && workspaceOf(p) === ws && canSee(p);
  };
  const list = data.tasks.filter(offered);
  return [...list.filter(x => x.project === t.project), ...list.filter(x => x.project !== t.project)];
}
