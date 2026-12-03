/* ---------- three-way merge of the workspace ----------
   When this tab's save loses the race (409), sync.js merges what the tab had last synced (base), what it
   tried to save (mine) and what the server has now (theirs), then saves the result. Lists of records with
   an id (tasks, comments, activity, ...) merge record by record, objects key by key. Where both sides
   changed the same value, theirs is kept and the path is reported. */

import { depCycle } from './deps.js';
import { workspaceViewNameKey } from './workspace-views.js';

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? v : structuredClone(v));
const byId = a => Array.isArray(a) && a.every(x => isObj(x) && 'id' in x) && new Set(a.map(x => x.id)).size === a.length;

function eq(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every(k => Object.hasOwn(b, k) && eq(a[k], b[k]));
}
export { eq as equalStateValue };

function merge3(base, mine, theirs, path, conflicts) {
  if (eq(mine, theirs) || eq(mine, base)) return clone(theirs);
  if (eq(theirs, base)) return clone(mine);
  if (byId(mine) && byId(theirs) && (base === undefined || byId(base))) return mergeList(base || [], mine, theirs, path, conflicts);
  if (isObj(mine) && isObj(theirs) && (base === undefined || isObj(base))) {
    const b = base || {};
    const out = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const v = merge3(b[k], mine[k], theirs[k], [...path, k], conflicts);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  conflicts.push(path);
  return clone(theirs);
}

/* Theirs' order is kept. A record only I added goes right after the record before it in my list (past any
   that only they added), or first if it was first: so appended lists stay appended, newest-first lists stay
   newest-first. A delete wins over an untouched record; an edit wins over a delete, and is reported. */
function mergeList(base, mine, theirs, path, conflicts) {
  const B = new Map(base.map(x => [x.id, x]));
  const M = new Map(mine.map(x => [x.id, x]));
  const T = new Set(theirs.map(x => x.id));
  const out = [];
  for (const t of theirs) {
    const b = B.get(t.id);
    if (M.has(t.id)) out.push(merge3(b, M.get(t.id), t, [...path, t.id], conflicts));
    else if (!b) out.push(clone(t));
    else if (!eq(t, b)) {
      conflicts.push([...path, t.id]);
      out.push(clone(t));
    }
  }
  mine.forEach((m, i) => {
    if (T.has(m.id)) return;
    const b = B.get(m.id);
    if (b && eq(m, b)) return;
    if (b) conflicts.push([...path, m.id]);
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex(x => x.id === mine[j].id);
      if (k < 0) continue;
      at = k + 1;
      while (at < out.length && !M.has(out[at].id)) at++;
      break;
    }
    out.splice(at, 0, clone(m));
  });
  return out;
}

/* Task keys come from project.seq, so both sides may have handed out the same key. Theirs keep theirs;
   mine get the next free number. A seq both sides bumped is settled here, so it is not a conflict. */
function rekey(data, base, mine, theirs, conflicts) {
  if (!Array.isArray(data?.tasks) || !Array.isArray(data.projects)) return conflicts;
  const indexProjects = projects => {
    const byId = new Map();
    for (const project of projects || []) {
      if (!byId.has(project.id)) byId.set(project.id, project);
    }
    return byId;
  };
  const mineProjects = indexProjects(mine?.projects);
  const theirProjects = indexProjects(theirs?.projects);
  const dataProjects = indexProjects(data.projects);
  for (const p of data.projects) {
    const seqs = [mineProjects.get(p.id)?.seq, theirProjects.get(p.id)?.seq].filter(Number.isFinite);
    if (seqs.length) p.seq = Math.max(p.seq ?? 0, ...seqs);
  }
  const taskKeys = branch => new Map((branch?.tasks || []).map(t => [t.id, t.key]));
  const baseKeys = taskKeys(base);
  const myKeys = taskKeys(mine);
  const theirKeys = taskKeys(theirs);
  const taken = new Set();
  const localTasks = [];
  for (const t of data.tasks) {
    if (t.key === myKeys.get(t.id) && t.key !== baseKeys.get(t.id) && t.key !== theirKeys.get(t.id)) localTasks.push(t);
    else taken.add(t.key?.toUpperCase());
  }
  const maxTaskNumberByProject = new Map();
  for (const task of [...data.tasks, ...(mine?.tasks || []), ...(theirs?.tasks || [])]) {
    const taskNumber = Number(String(task.key).split('-').pop()) || 0;
    maxTaskNumberByProject.set(task.project, Math.max(maxTaskNumberByProject.get(task.project) ?? 0, taskNumber));
  }
  for (const t of localTasks) {
    const p = dataProjects.get(t.project);
    if (taken.has(t.key.toUpperCase()) && p) {
      p.seq = Math.max(p.seq ?? 200, maxTaskNumberByProject.get(p.id) ?? 0);
      do t.key = `${p.key}-${++p.seq}`;
      while (taken.has(t.key.toUpperCase()));
    }
    taken.add(t.key.toUpperCase());
  }
  return conflicts.filter(c => !(c[0] === 'data' && c[1] === 'projects' && c[3] === 'seq' && c.length === 4));
}

function reconcileMembers(data, conflicts) {
  if (!Array.isArray(data?.members)) return;
  const memberIds = new Set(data.members.map(member => member.id));
  for (const task of data.tasks || []) {
    if (task.assignee == null || memberIds.has(task.assignee)) continue;
    task.assignee = null;
    conflicts.push(['data', 'tasks', task.id, 'assignee']);
  }
  for (const project of data.projects || []) {
    if (!Array.isArray(project.members)) continue;
    project.members = project.members.filter(id => {
      if (memberIds.has(id)) return true;
      conflicts.push(['data', 'projects', project.id, 'members', id]);
      return false;
    });
  }
}

function reconcileDependencies(data, theirs, conflicts) {
  if (!Array.isArray(data?.tasks)) return;
  const saved = new Map((theirs?.tasks || []).map(t => [t.id, new Set(t.deps || [])]));
  const accepted = new Map(data.tasks.map(t => [t.id, { deps: [] }]));
  // Add saved edges first so any local edge that completes a cycle is the one dropped.
  for (const savedFirst of [true, false]) {
    for (const task of data.tasks) {
      for (const id of task.deps || []) {
        if ((saved.get(task.id)?.has(id) ?? false) !== savedFirst) continue;
        if (depCycle(data, task, id, accepted)) conflicts.push(['data', 'tasks', task.id, 'deps', id]);
        else accepted.get(task.id).deps.push(id);
      }
    }
  }
  for (const task of data.tasks) {
    if (!task.deps) continue;
    const kept = new Set(accepted.get(task.id).deps);
    task.deps = task.deps.filter(id => kept.has(id));
  }
}

/* Concurrent saves can use the same name. Keep both records and preserve the server's name. */
function reconcileWorkspaceViewNames(data, theirs, conflicts) {
  const names = new Set();
  const duplicates = [];
  const remote = new Map((theirs?.savedViews || []).map(view => [view.id, view]));
  const views = (data?.savedViews || []).filter(view => view.project === null && typeof view.name === 'string');
  const onServer = view => remote.get(view.id)?.name === view.name && remote.get(view.id)?.workspace === view.workspace;
  for (const view of [...views.filter(onServer), ...views.filter(view => !onServer(view))]) {
    const key = view.workspace + ':' + workspaceViewNameKey(view.name);
    if (names.has(key)) duplicates.push(view);
    else names.add(key);
  }
  for (const view of duplicates) {
    const stem = view.name.trim();
    let n = 2;
    let key;
    do {
      view.name = `${stem} (${n++})`;
      key = view.workspace + ':' + workspaceViewNameKey(view.name);
    } while (names.has(key));
    names.add(key);
    conflicts.push(['data', 'savedViews', view.id, 'name']);
  }
}

export function mergeState(base, mine, theirs) {
  const mergeConflicts = [];
  const state = merge3(base, mine, theirs, [], mergeConflicts);
  const conflicts = rekey(state?.data, base?.data, mine?.data, theirs?.data, mergeConflicts);
  reconcileMembers(state?.data, conflicts);
  reconcileWorkspaceViewNames(state?.data, theirs?.data, conflicts);
  reconcileDependencies(state?.data, theirs?.data, conflicts);
  return { state, conflicts };
}

/* Treat the action's result as the common ancestor, so the change from after to before is the inverse.
   Later changes win conflicts, and the usual key repair applies to any restored tasks. */
export function revertState(before, after, current) {
  const { state } = mergeState({ data: after }, { data: before }, { data: current });
  // Project order contains ids directly. Restore removed entries alongside any projects added since.
  if (!eq(before.projOrder, after.projOrder)) {
    const records = (ids = []) => ids.map(id => ({ id }));
    const projects = new Set(state.data.projects.map(p => p.id));
    state.data.projOrder = mergeList(records(after.projOrder), records(before.projOrder), records(current.projOrder), ['data', 'projOrder'], [])
      .map(p => p.id)
      .filter(id => projects.has(id));
  }
  return state.data;
}
