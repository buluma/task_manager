/* ---------- store ---------- */
import { TODAY, diffD, iso, parse, uid } from './utils.js';
import { PCOLORS } from './constants.js';
import { teamsOf } from './teams.js';
import { adoptPriorities } from './priorities.js';
import { adoptLabels } from './labels.js';
import { emptyWorkspace } from '../data/seed.js';
import { hasPending, initialize, needsSeed, push, stage } from './sync.js';
import { cycleStart } from './cycles.js';
import { inWorkspace, isWorkspace } from './workspaces.js';
import { read, write } from './persist.js';
import { pruneHistory } from './history.js';
import { addClosed } from './closed-totals.js';
import { backfillClosedAt } from './tasks.js';
import { pruneWorkspaceViewDrafts } from './workspace-views.js';

export const STORE_KEY = 'gr8r.v2';
/* The workspace this device shows (personal, work or all), kept apart from the synced state so each device has its own. */
export const WS_KEY = 'gr8r.workspace';
function savedWorkspace() {
  try {
    const v = localStorage.getItem(WS_KEY);
    return isWorkspace(v) ? v : 'all';
  } catch {
    return 'all';
  }
}
export const DEVICE_PREFS = ['theme', 'accent', 'side', 'density', 'motion', 'dateFmt', 'home', 'openTasks', 'drawerW'];
const devicePrefs = prefs => Object.fromEntries(DEVICE_PREFS.filter(k => prefs && Object.hasOwn(prefs, k)).map(k => [k, prefs[k]]));
const sharedPrefs = prefs => Object.fromEntries(Object.entries(prefs).filter(([k]) => !DEVICE_PREFS.includes(k)));
export const DEFAULT_PREFS = {
  theme: 'system',
  accent: 'indigo',
  side: 'comfortable',
  density: 'comfortable',
  weekStart: 1,
  dateFmt: 'MMM d',
  motion: 'system',
  home: 'home',
  openTasks: 'drawer',
  drawerW: null,
  name: 'Me',
  title: '',
};
export async function load() {
  const j = await read(STORE_KEY);
  if (j && j.data && j.data.tasks) return j;
  /* storage blocked or corrupt: start from seed data */
  return null;
}
/* The server copy wins when there is one; this browser's copy (persist.js) is the cache and the offline fallback. */
const local = await load();
export const saved = await initialize(local);
export const S = {
  data: saved?.data || emptyWorkspace(),
  prefs: Object.assign({}, DEFAULT_PREFS, saved?.prefs || {}, devicePrefs(local?.prefs)),
  views: pruneWorkspaceViewDrafts(saved?.data || {}, saved?.views || {}),
  ui: {
    fx: {},
    route: 'home',
    params: {},
    history: [],
    collapsed: !!local?.collapsed,
    mnav: false,
    expanded: { p1: true },
    drawer: null,
    drawerFull: false,
    drawerTab: 'comments',
    modals: [],
    pop: null,
    palette: null,
    offline: false,
    sel: new Set(),
    composer: null,
    editCell: null,
    cmtEdit: null,
    openTasks: {},
    collapsedGroups: {},
    calDate: iso(TODAY),
    calMode: 'month',
    tlZoom: 'week',
    tlGroup: 'status',
    fileView: 'grid',
    projView: 'grid',
    homeTab: 'upcoming',
    inboxCat: 'all',
    inboxUnread: false,
    inboxSel: null,
    settings: 'appearance',
    searchQ: '',
    searchCat: 'all',
    myView: 'list',
    membersTab: 'members',
    collapsedCols: {},
    workspace: savedWorkspace(),
    errors: {},
    drafts: {},
  },
};
adoptPriorities(S.data);
adoptLabels(S.data);
// Profile/calendar preferences and views are shared; appearance and navigation preferences stay on this device.
const snapshot = () => ({ data: S.data, prefs: sharedPrefs(S.prefs), views: S.views });
export function adoptState(state) {
  S.data = state.data;
  S.prefs = { ...DEFAULT_PREFS, ...sharedPrefs(state.prefs || {}), ...devicePrefs(S.prefs) };
  S.views = pruneWorkspaceViewDrafts(state.data, state.views || {});
  adoptPriorities(S.data);
  adoptLabels(S.data);
  cache();
}
export function cache() {
  write(STORE_KEY, { ...snapshot(), prefs: S.prefs, collapsed: S.ui.collapsed });
}
export let _saveT;
export function save() {
  backfillClosedAt(S.data); // before pruning, which drops the activity it dates from
  pruneHistory(S.data, Date.now());
  cache();
  const state = structuredClone(snapshot());
  stage(state);
  clearTimeout(_saveT);
  _saveT = setTimeout(() => push(), 150);
}

// First run against a server with nothing saved: seed it with what this browser already has.
if (hasPending() || needsSeed()) save();

/* ---------- lookups ---------- */
export const currentCycle = () => cycleStart(iso(new Date()), +S.prefs.weekStart);
export const D = () => S.data;
export const me = () => D().members.find(m => m.id === D().me);
export const mem = id => D().members.find(m => m.id === id);
export const proj = id => D().projects.find(p => p.id === id);
export const task = id => D().tasks.find(t => t.id === id);
export const pColor = p => PCOLORS[p?.color] || PCOLORS.slate;
/* Whether `p` is in the workspace this device shows (all of them under 'all'). */
export const inView = p => inWorkspace(p, S.ui.workspace);
// Favorited projects come first; within each group the sidebar order (projOrder) holds.
const workspaceProjects = (data, workspace) =>
  data.projOrder
    .map(id => data.projects.find(p => p.id === id))
    .filter(Boolean)
    .filter(p => !p.archived && inWorkspace(p, workspace))
    .sort((a, b) => !!b.fav - !!a.fav);
export const visibleProjects = () => workspaceProjects(D(), S.ui.workspace);
// A task or activity row can outlive its project (purge, a hand-made state); treat that as not visible.
const canMemberSee = (p, member) => !!p && (!p.private || p.members.includes(member));
export const canSee = p => canMemberSee(p, D().me);
// Task creation resolves the starter id and handles it if the project has been removed.
export const defaultTaskProjectId = (data, workspace) =>
  workspaceProjects(data, workspace).find(p => p.status !== 'complete' && canMemberSee(p, data.me))?.id || 'p1';
export const tasksOf = pid => D().tasks.filter(t => t.project === pid && !t.archived);
export const allTasks = () =>
  D().tasks.filter(t => {
    const p = proj(t.project);
    return !t.archived && canSee(p) && inView(p);
  });
/* Shared project visibility for workspace feeds, events, Inbox and Archive. Unlinked items are app-wide. */
export const projectHere = p => canSee(p) && inView(p);
export const eventsHere = () => D().events.filter(e => !e.project || projectHere(proj(e.project)));
export const activityHere = () =>
  D().activity.filter(a => (a.project ? projectHere(proj(a.project)) : a.task ? projectHere(proj(task(a.task)?.project)) : true));
// An item whose task moved to closed.json is placed by the project the move recorded on it; one whose task is gone
// with no project recorded (deleted) can't be placed in a workspace, so it stays hidden.
export const notifsHere = () => D().notifs.filter(n => !n.task || projectHere(proj(task(n.task)?.project ?? n.project)));
export const archivedTasksHere = () => D().tasks.filter(t => t.archived && projectHere(proj(t.project)) && !proj(t.project).archived);
export const archivedProjectsHere = () => D().projects.filter(p => p.archived && projectHere(p));
/* Done and cancelled are the two finished states; everything else is still open. */
export const isOpen = t => t.status !== 'done' && t.status !== 'cancelled';
export const isOver = t => t.due && isOpen(t) && diffD(parse(t.due), TODAY) < 0;
export const commentsOf = tid => D().comments.filter(c => c.task === tid);
/* Counts of tasks the server moved to closed.json (closed-totals.js): for one project, or for every project this
   page can see (the same projects allTasks draws from). */
export const closedOf = pid => addClosed(D().closedTotals, [pid]);
export const closedHere = () =>
  addClosed(
    D().closedTotals,
    D()
      .projects.filter(p => canSee(p) && inView(p))
      .map(p => p.id),
  );
export function progressOf(pid) {
  const ts = tasksOf(pid).filter(t => t.status !== 'cancelled');
  const moved = closedOf(pid).done;
  if (!ts.length && !moved) return 0;
  return Math.round(((ts.filter(t => t.status === 'done').length + moved) / (ts.length + moved)) * 100);
}
export function taskProg(t) {
  if (t.status === 'done') return 100;
  if (t.status === 'cancelled') return 0;
  if (t.subtasks.length) return Math.round((t.subtasks.filter(s => s.done).length / t.subtasks.length) * 100);
  return { backlog: 0, todo: 5, progress: 45, review: 80 }[t.status] || 0;
}

/* ---------- activity + notification helpers ---------- */
export function logAct(verb, t, extra = '') {
  D().activity.unshift({ id: uid('a'), by: D().me, verb, task: t?.id || null, project: t?.project || null, at: Date.now(), extra });
  if (t) t.updated = Date.now();
}

/* ---------- teams (workspace data, seeded on first use) ---------- */
export const NO_TEAM = { id: '', name: 'No team', icon: 'users', c: '#8A867E', desc: '' };
export const teamsList = () => teamsOf(D());
export function team(id) {
  return teamsList().find(t => t.id === id) || null;
}
export const TM = new Proxy({}, { get: (_, k) => team(k) || NO_TEAM });
