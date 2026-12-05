/* Personal sync server: stores the whole app state as one JSON file and serves the built app.
   Revision numbers stop a stale tab or device from silently overwriting newer data. */
import http from 'node:http';
import { normalizeState } from './state.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ApiError, actorOf, archiveTask, changeCtx, createTask, findTask, isDate, listTasks, localIso, patchTask, purgeTask, rand } from './tasks.js';
import { archiveProject, createProjectNote, createProject, findProject, listProjects, patchProject, purgeProject } from './projects.js';
import { addDep, addSubtask, deleteSubtask, listDeps, patchSubtask, removeDep } from './relations.js';
import { addComment, deleteComment, editComment, existingPrLink, linkPr, listComments, validatePrLink } from './comments.js';
import { listNotifications, prepareNotification, setRead } from './notifications.js';
import { reportRunnerState, runnerStatus, setRunnerPaused } from '../src/core/runner.js';
import { addAgent, findAgent, listAgents } from './agents.js';
import { backfillClosedAt, changeTask } from '../src/core/tasks.js';
import { cycleStart, rollCycles } from '../src/core/cycles.js';
import { pruneHistory } from '../src/core/history.js';
import { summarizeClosed } from '../src/core/closed-totals.js';
import { bringBack, checkClosed, dropStored, emptyClosed, findStored, moveClosed, reconcileSave, searchStored, withStored } from './closed.js';
import { createPrStates, createPullLister, linkedPrRefs, prEvent, prKeysIn, reviewPrs } from './github.js';
import { addPriority, deletePriority, listPriorities, patchPriority } from './priorities.js';
import { changeLabel, createLabel, deleteLabel, listLabels } from './labels.js';
import { FILE_NAME, FILE_TYPES, MAX_FILE, storeFile, unreferencedFiles } from './files.js';
import {
  addMilestone,
  createMembers,
  createTeam,
  deleteMember,
  deleteMilestone,
  deleteTeam,
  listMembers,
  listMilestones,
  listTeams,
  patchMember,
  patchMilestone,
  patchTeam,
} from './people.js';

const MAX_BODY = 10 * 1024 * 1024;
const MAX_PR_REFS = 200;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};
/* Views are HTML strings, so a missed esc() is an injection. This keeps one from running script: only bundled
   files execute. Inline style attributes are everywhere, and Geist comes from Google Fonts. */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/* `token` (GR8R_TOKEN) guards the task, project and priority APIs. /api/rev and /api/state stay open for browser
   sync, and /api/files and /files/ for the images comments show, so every request must also use a configured Host. Uploaded images
   go to `filesDir`, a files/ folder beside the data file unless given; `backupsDir` (backups/ beside it) holds the
   daily snapshots, whose images are kept as long as the snapshots are. `githubToken` is for PR states (github.js); `prStates`
   and `pulls` replace the GitHub lookups in tests, or `githubFetch` the network under them. `closedDays` (GR8R_CLOSED_DAYS)
   turns on moving tasks closed that many days ago into closed.json beside the data file (closed.js); unset, nothing
   moves, but tasks already moved are still read, brought back and reconciled. */
export function createApp({
  dataFile,
  distDir,
  filesDir = path.join(path.dirname(dataFile), 'files'),
  backupsDir = path.join(path.dirname(dataFile), 'backups'),
  now = () => new Date(),
  token,
  allowedHosts = ['localhost', '127.0.0.1', '::1'],
  githubToken,
  githubFetch = globalThis.fetch,
  prStates,
  pulls,
  closedDays,
}) {
  const primary = readStoredFile(dataFile);
  let primaryKnownGood = primary !== null;
  let current = primary ?? readStoredFile(`${dataFile}.bak`);
  const saveState = next => {
    const rotate = primaryKnownGood;
    // Only trust the primary again once the write and directory sync have finished.
    primaryKnownGood = false;
    writeStored(dataFile, next, rotate);
    primaryKnownGood = true;
    current = next;
  };
  const closedFile = path.join(path.dirname(dataFile), 'closed.json');
  let closed = emptyClosed();
  // An unreadable closed.json may hold the only copy of the tasks in it: keep it as it is and move nothing more.
  let closedBroken = false;
  try {
    closed = checkClosed(JSON.parse(fs.readFileSync(closedFile, 'utf8')));
  } catch (e) {
    if (e.code !== 'ENOENT') {
      closedBroken = true;
      console.error(`unreadable ${closedFile}, moving closed tasks is off until it is fixed: ${e.message}`);
    }
  }
  // data.closedTotals is there only while something has moved, so a workspace that never moves anything is unchanged.
  const setTotals = (d, totals) => {
    if (totals && Object.keys(totals).length) d.closedTotals = totals;
    else delete d.closedTotals;
  };
  const saveClosed = next => {
    if (closedBroken) throw new ApiError(503, `${closedFile} is unreadable; fix or restore it first`);
    writeStored(closedFile, next);
    closed = next;
  };
  const withoutRemovedProjects = (store, projects) => {
    const projectIds = new Set(projects.map(p => p.id));
    const removed = store.tasks.filter(t => !projectIds.has(t.project)).map(t => t.id);
    if (!removed.length) return store;
    const next = { ...store };
    dropStored(next, removed);
    return next;
  };
  const trustedHosts = new Set(allowedHosts.map(normalizeHostname).filter(Boolean));

  /* GitHub refusing or unreachable (github.js) stops PR states, the PR finder and the merge check. The first failure
     of an outage is logged at once; it is raised in the Inbox only if GitHub is still failing 15 minutes later, so a
     timeout that clears on the next call stays quiet. GitHub answering again ends the outage, and is logged. */
  const RAISE_AFTER = 15 * 60e3;
  let outage = null; // { since, raised }
  function reportGitHub(problem) {
    if (!problem) {
      if (outage) console.log('GitHub is answering again');
      outage = null;
      return;
    }
    const why = `${problem.status || 'unreachable'}${problem.message ? ` ${problem.message}` : ''}`;
    const t = now().getTime();
    if (!outage) {
      outage = { since: t, raised: false };
      console.error(`GitHub: ${why}`);
    }
    if (outage.raised || t - outage.since < RAISE_AFTER || !current) return;
    outage.raised = true;
    const hint = problem.status === 401 ? 'check GR8R_GITHUB_TOKEN' : 'it will be retried';
    asGitHub((d, p, today, at) =>
      (d.notifs ??= []).push({
        id: 'n' + rand(),
        type: 'update',
        by: d.actor,
        text: problem.status ? 'GitHub is refusing requests' : 'GitHub can’t be reached',
        snippet: `${why}: ${hint}. PR states, the PR finder and the merge check are paused until it answers.`,
        at,
        read: false,
      }),
    );
  }
  prStates ??= createPrStates({ token: githubToken, fetch: githubFetch, report: reportGitHub });
  pulls ??= createPullLister({ token: githubToken, fetch: githubFetch, report: reportGitHub });
  const digest = s => crypto.createHash('sha256').update(s).digest();
  const expected = token ? digest(`Bearer ${token}`) : null;
  function authorize(req, res) {
    if (!expected || crypto.timingSafeEqual(digest(req.headers.authorization || ''), expected)) return;
    res.setHeader('www-authenticate', 'Bearer realm="gr8r"');
    throw new ApiError(401, 'unauthorized: send "Authorization: Bearer <token>" (the CLI reads GR8R_TOKEN)');
  }

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  function readBody(req, limit = MAX_BODY) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', c => {
        size += c.length;
        // Keep draining instead of destroying the socket, or the client sees a reset instead of the 413.
        if (size > limit) reject(Object.assign(new Error('too large'), { status: 413 }));
        else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  const sameOrigin = req => {
    if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new ApiError(403, 'cross-origin write refused');
  };

  /* Shared guard for every write: same-origin only, JSON only, bounded size. */
  async function readJson(req, what) {
    sameOrigin(req);
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new ApiError(415, 'content-type must be application/json');
    try {
      return JSON.parse((await readBody(req)).toString('utf8'));
    } catch (e) {
      if (e.status === 413) throw new ApiError(413, `${what} too large`);
      throw new ApiError(400, 'invalid JSON');
    }
  }

  /* An image upload: the raw bytes, same-origin, at most MAX_FILE. storeFile checks what the bytes really are. */
  async function readImage(req) {
    sameOrigin(req);
    if (!/^image\//.test(req.headers['content-type'] || '')) throw new ApiError(415, 'content-type must be an image (png, jpeg, gif or webp)');
    let buf;
    try {
      buf = await readBody(req, MAX_FILE);
    } catch (e) {
      if (e.status === 413) throw new ApiError(413, `image too large: at most ${MAX_FILE / 1024 / 1024} MB`);
      throw e;
    }
    if (!buf.length) throw new ApiError(400, 'empty upload');
    const name = storeFile(filesDir, buf);
    return { url: `/files/${name}`, type: FILE_TYPES[path.extname(name).slice(1)], size: buf.length };
  }

  async function handleState(req, res) {
    if (req.method === 'GET') {
      if (!current) return json(res, 404, { error: 'no state saved yet' });
      return json(res, 200, current);
    }
    if (req.method !== 'PUT') {
      res.setHeader('allow', 'GET, PUT');
      return json(res, 405, { error: 'method not allowed' });
    }
    const body = await readJson(req, 'state');
    if (!Number.isInteger(body?.baseRev) || body.baseRev < 0 || !body?.state?.data)
      return json(res, 400, { error: 'expected { baseRev: integer, state: { data: { tasks } } }' });
    const rev = current?.rev ?? 0;
    if (body.baseRev !== rev) return json(res, 409, { rev });
    // A tab may still hold tasks moved to closed.json since it loaded, or depend on one: settle those first, so
    // its save is not refused (which it would retry for ever). A malformed save is left for normalizeState to report.
    const incoming = structuredClone(body.state);
    let store = { ...closed };
    let reopened = [];
    try {
      reopened = reconcileSave(incoming.data, store);
    } catch {
      // Discard anything it changed before failing; the store is then written only from a complete reconcile.
      store = { ...closed };
      reopened = [];
    }
    let state;
    try {
      state = normalizeState(incoming, { previousTasks: current?.state.data.tasks });
    } catch (e) {
      throw new ApiError(400, e.message);
    }
    if (closedBroken && current?.state.data.projects.some(p => !state.data.projects.some(next => next.id === p.id)))
      throw new ApiError(503, `${closedFile} is unreadable; fix or restore it first`);
    let after = current ? withoutRemovedProjects(store, state.data.projects) : store;
    if (reopened.length) {
      after = { ...after };
      dropStored(after, reopened);
    }
    // The counts of the moved tasks are the server's, whatever the save sends (closed-totals.js).
    // Unreadable closed.json: the store read as empty, so keep the counts the state already has.
    setTotals(state.data, closedBroken ? current?.state.data.closedTotals : summarizeClosed(after.tasks));
    // closed.json gains what leaves the save before the state is written, and loses what came back after it, so a
    // crash between the writes leaves a task in both files (which the next save or move settles), never in neither.
    if (store.tasks !== closed.tasks || store.comments !== closed.comments) saveClosed(store);
    // Date closed tasks from their activity before old activity is pruned.
    backfillClosedAt(state.data);
    pruneHistory(state.data, now().getTime());
    const next = { rev: rev + 1, state };
    saveState(next);
    if (after !== store) saveClosed(after);
    return json(res, 200, { rev: current.rev, closedTotals: state.data.closedTotals ?? null });
  }

  /* Runs one task change against a copy of the state; it only becomes current once it is on disk. `actor` is the
     member id the change is logged to (an agent), or undefined for the owner; it lives on the copy only while the
     change runs. */
  function mutateAs(actor, change) {
    if (!current) throw new ApiError(409, 'no workspace yet: open the app once so it can save its starting state');
    const state = structuredClone(current.state);
    if (actor) state.data.actor = actor;
    const result = change(state.data, state.prefs, localIso(now()), now().getTime(), state.views);
    delete state.data.actor;
    backfillClosedAt(state.data);
    pruneHistory(state.data, now().getTime());
    const next = { rev: current.rev + 1, state };
    saveState(next);
    return result;
  }
  /* A change the server makes on GitHub's account (the PR finder, the merge check, GitHub failures): it runs as the
     GitHub agent, registered the first time it is needed, so its links, moves and Inbox items are not taken for the
     owner's. (A human member already called GitHub keeps the name; the change is then the owner's.) */
  function asGitHub(change) {
    return mutateAs(undefined, (d, ...rest) => {
      const agent = d.members.find(m => m.agent && m.id === 'agent-github');
      if (agent) d.actor = agent.id;
      else
        try {
          d.actor = addAgent(d, { name: 'GitHub' }).id;
        } catch {
          d.actor = d.me;
        }
      return change(d, ...rest);
    });
  }
  /* The app rolls unfinished work into the new cycle while a tab is open; this does the same for API callers when
     none is, so `--cycle current` is right on Monday morning. Both sides roll to the same values, so a tab that
     rolled too merges cleanly. Nothing is written when nothing moves. */
  function rollDue() {
    if (!current) return;
    const cur = cycleStart(localIso(now()), +(current.state.prefs?.weekStart ?? 1));
    if (!rollCycles(structuredClone(current.state.data.tasks), cur)) return;
    mutateAs(undefined, d => rollCycles(d.tasks, cur));
  }
  /* Moves tasks closed more than closedDays ago into closed.json (closed.js). index.js runs it at start and every few
     hours. closed.json is written before the state, so a crash leaves them in both, never in neither. Returns the
     keys moved; nothing is written when nothing moves. */
  function moveClosedWork() {
    if (!closedDays || closedBroken || !current) return [];
    // Tasks stored before closedAt existed are dated on the next write; date a copy here so they count as due.
    const probe = { tasks: structuredClone(current.state.data.tasks), activity: current.state.data.activity };
    backfillClosedAt(probe);
    const cutoff = now().getTime() - closedDays * 864e5;
    const due = probe.tasks.some(t => (t.status === 'done' || t.status === 'cancelled') && !t.archived && t.closedAt != null && t.closedAt < cutoff);
    if (!due) return [];
    return mutateAs(undefined, d => {
      backfillClosedAt(d);
      const store = { ...closed };
      const keys = moveClosed(d, store, now().getTime(), closedDays);
      setTotals(d, summarizeClosed(store.tasks));
      if (keys.length) saveClosed(store);
      return keys;
    });
  }
  /* Restore moved work on the same draft as its edit. Keep the closed copy until that draft is durable. */
  function mutateTaskAs(actor, key, change) {
    let after;
    const result = mutateAs(actor, (d, prefs, today, t) => {
      rollCycles(d.tasks, cycleStart(today, +(prefs?.weekStart ?? 1)));
      const stored = !findStored(d, key) && findStored(closed, key);
      if (stored) bringBack(d, closed, stored);
      const result = change(d, prefs, today, t);
      if (stored) {
        after = { ...closed };
        dropStored(after, [stored.id]);
        setTotals(d, summarizeClosed(after.tasks));
      }
      return result;
    });
    if (after) saveClosed(after);
    return result;
  }
  const taskView = key => withStored(needState().data, closed, key);
  const needState = () => {
    if (!current) throw new ApiError(409, 'no workspace yet: open the app once so it can save its starting state');
    return current.state;
  };
  /* Everything that can point to an uploaded image: the state, its .bak and the snapshots in backupsDir, so restoring
     one never finds its images gone. A backup that can't be read stops the caller rather than being skipped. */
  const imageReferences = () => {
    const texts = [JSON.stringify(needState())];
    let snaps = [];
    try {
      snaps = fs.readdirSync(backupsDir).filter(f => f.endsWith('.json'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    for (const f of [`${dataFile}.bak`, closedFile, `${closedFile}.bak`, ...snaps.map(f => path.join(backupsDir, f))]) {
      try {
        texts.push(fs.readFileSync(f, 'utf8'));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    }
    return texts;
  };

  async function handleApi(req, res, url) {
    const parts = url.pathname.split('/').slice(2).map(decodeURIComponent);
    const [what, key] = parts;
    const method = req.method;
    const allow = (...m) => {
      if (m.includes(method)) return;
      res.setHeader('allow', m.join(', '));
      throw new ApiError(405, 'method not allowed');
    };
    if (what === 'rev' && parts.length === 1) {
      allow('GET');
      return json(res, 200, { rev: current?.rev ?? 0 });
    }
    /* Open like /api/rev, for the browser's PR icons; it only asks GitHub about PRs linked in a comment, so it
       cannot be used to probe other repos with the token. */
    if (what === 'prs' && parts.length === 1) {
      allow('GET');
      const refs = [...new Set(url.searchParams.getAll('ref'))];
      if (refs.length > MAX_PR_REFS) throw new ApiError(400, `at most ${MAX_PR_REFS} refs at a time`);
      const linked = linkedPrRefs(needState().data);
      const found = await prStates(refs.filter(r => linked.has(r)));
      return json(res, 200, { prs: Object.fromEntries(refs.map(r => [r, found[r] ?? null])) });
    }
    /* Open like /api/state, which the app already writes with no token: the app uploads the images pasted into a
       comment. It is same-origin, image-only and capped, but each upload is kept, so it trusts the tailnet with disk. */
    if (what === 'files' && parts.length === 1) {
      allow('POST');
      return json(res, 201, { file: await readImage(req) });
    }
    /* Tasks moved to closed.json (closed.js), for the app's "Older closed work" lists, search and moved-task view.
       Read-only and open like /api/state, which they were part of: they hold nothing it didn't. */
    if (what === 'closed' && parts.length === 1) {
      allow('GET');
      const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 200);
      const project = url.searchParams.get('project') || undefined;
      const cycle = url.searchParams.get('cycle') || undefined;
      if (cycle !== undefined && !isDate(cycle)) throw new ApiError(400, 'cycle must be YYYY-MM-DD');
      return json(res, 200, searchStored(closed, needState().data, { project, q: url.searchParams.get('q') || undefined, cycle, limit }));
    }
    if (what === 'closed' && parts.length === 2) {
      allow('GET');
      const t = findStored(closed, key);
      if (!t || needState().data.tasks.some(x => x.id === t.id)) throw new ApiError(404, `no moved task ${key}`);
      return json(res, 200, { task: t, comments: closed.comments.filter(c => c.task === t.id) });
    }
    authorize(req, res);
    const taskWrite = what === 'tasks' && parts.length >= 2 && method !== 'GET';
    if (!taskWrite) rollDue();
    // Uploaded images nothing points to any more (files.js); a GET only lists them.
    if (what === 'files' && key === 'unreferenced' && parts.length === 2) {
      allow('GET', 'DELETE');
      const files = unreferencedFiles(filesDir, imageReferences(), { now: now().getTime() });
      if (method === 'DELETE') {
        for (const f of files) fs.rmSync(path.join(filesDir, f.name), { force: true });
        if (files.length) console.log(`Files: deleted ${files.length} unreferenced: ${files.map(f => f.name).join(', ')}`);
      }
      return json(res, 200, { files });
    }
    // X-Gr8r-Agent attributes a write to a registered agent; it is not authentication (see agents.js).
    const named = req.headers['x-gr8r-agent'];
    const actor = named === undefined ? undefined : findAgent(needState().data, named).id;
    const mutate = change => (taskWrite ? mutateTaskAs(actor, key, change) : mutateAs(actor, change));
    if (what === 'agents' && parts.length === 1) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, { agents: listAgents(needState().data) });
      const body = await readJson(req, 'agent');
      return json(res, 201, { agent: mutate(d => addAgent(d, body)) });
    }
    /* The workspace-wide runner pause (src/core/runner.js). `paused` is the owner's request (the CLI's runner
       pause/resume); `state` is the runner reporting it has acted on it. A request that changes nothing saves nothing,
       so the runner can report on every tick without bumping the revision. */
    if (what === 'runner' && parts.length === 1) {
      allow('GET', 'PATCH');
      const view = data => ({ ...(data.runner ?? {}), status: runnerStatus(data) });
      if (method === 'GET') return json(res, 200, { runner: view(needState().data) });
      const body = await readJson(req, 'runner');
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'runner must be an object');
      const unknown = Object.keys(body).filter(k => k !== 'paused' && k !== 'state');
      if (unknown.length) throw new ApiError(400, `unknown runner field: ${unknown.join(', ')}`);
      if (!('paused' in body) && !('state' in body)) throw new ApiError(400, 'send paused or state');
      const apply = (d, t) => {
        let changed = false;
        try {
          if ('paused' in body) changed = setRunnerPaused(d, body.paused, { by: actorOf(d), now: t }) || changed;
          if ('state' in body) changed = reportRunnerState(d, body.state, t) || changed;
        } catch (e) {
          throw new ApiError(400, e.message);
        }
        return changed;
      };
      // Try it on a copy first: only a change goes through mutate and gets a new revision.
      const probe = { ...needState().data, runner: structuredClone(needState().data.runner) };
      if (!apply(probe, now().getTime())) return json(res, 200, { runner: view(needState().data) });
      mutate((d, p, today, t) => apply(d, t));
      return json(res, 200, { runner: view(needState().data) });
    }
    if (what === 'notifications' && parts.length === 1) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, { notifications: listNotifications(needState().data, url.searchParams) });
      const body = await readJson(req, 'notification');
      const { unchanged, apply } = prepareNotification(needState().data, body, actor);
      return json(res, 201, { notification: unchanged ?? mutate((d, p, today, t) => apply(d, t)) });
    }
    if (what === 'notifications' && parts.length === 2) {
      allow('PATCH');
      const body = await readJson(req, 'notification');
      return json(res, 200, { notification: mutate(d => setRead(d, key, body)) });
    }
    if (what === 'projects' && parts.length === 1) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, { projects: listProjects(needState().data, url.searchParams) });
      const body = await readJson(req, 'project');
      return json(res, 201, { project: mutate((d, p, today, t) => createProject(d, today, body, t)) });
    }
    if (what === 'projects' && parts.length === 2) {
      allow('GET', 'PATCH', 'DELETE');
      if (method === 'GET') return json(res, 200, { project: findProject(needState().data, key) });
      if (method === 'DELETE') {
        if (url.searchParams.get('purge')) {
          let after = closed;
          const result = mutate(d => {
            const purged = purgeProject(d, key);
            if (closedBroken) throw new ApiError(503, `${closedFile} is unreadable; fix or restore it first`);
            after = withoutRemovedProjects(closed, d.projects);
            setTotals(d, summarizeClosed(after.tasks));
            return purged;
          });
          // The project deletion must be durable before dropping the only copies of its moved work.
          if (after !== closed) saveClosed(after);
          return json(res, 200, result);
        }
        return json(res, 200, { project: mutate((d, p, today, t) => archiveProject(d, key, t)) });
      }
      const body = await readJson(req, 'project');
      return json(res, 200, { project: mutate((d, p, today, t) => patchProject(d, key, body, t)) });
    }
    if (what === 'projects' && parts[2] === 'notes' && parts.length === 3) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, { notes: findProject(needState().data, key).notes ?? [] });
      const body = await readJson(req, 'project note');
      return json(res, 201, { note: mutate((d, p, today, t) => createProjectNote(d, key, body, t)) });
    }
    if (what === 'projects' && parts[2] === 'milestones' && parts.length === 3) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, { milestones: listMilestones(needState().data, key) });
      const body = await readJson(req, 'milestone');
      return json(res, 201, { milestone: mutate(d => addMilestone(d, key, body)) });
    }
    if (what === 'projects' && parts[2] === 'milestones' && parts.length === 4) {
      allow('PATCH', 'DELETE');
      if (method === 'DELETE') return json(res, 200, { milestone: mutate(d => deleteMilestone(d, key, parts[3])) });
      const body = await readJson(req, 'milestone');
      return json(res, 200, { milestone: mutate(d => patchMilestone(d, key, parts[3], body)) });
    }
    if (what === 'members' && parts.length === 1) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, { members: listMembers(needState().data) });
      const body = await readJson(req, 'member');
      return json(res, 201, { members: mutate(d => createMembers(d, body)) });
    }
    if (what === 'members' && parts.length === 2) {
      allow('PATCH', 'DELETE');
      if (method === 'DELETE') return json(res, 200, { member: mutate(d => deleteMember(d, key)) });
      const body = await readJson(req, 'member');
      return json(res, 200, { member: mutate(d => patchMember(d, key, body)) });
    }
    if (what === 'teams' && parts.length === 1) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, { teams: listTeams(needState().data) });
      const body = await readJson(req, 'team');
      return json(res, 201, { team: mutate(d => createTeam(d, body)) });
    }
    if (what === 'teams' && parts.length === 2) {
      allow('PATCH', 'DELETE');
      if (method === 'DELETE') return json(res, 200, { team: mutate(d => deleteTeam(d, key)) });
      const body = await readJson(req, 'team');
      return json(res, 200, { team: mutate(d => patchTeam(d, key, body)) });
    }
    if (what === 'labels' && parts.length === 1) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, { labels: listLabels(needState().data) });
      const body = await readJson(req, 'label');
      return json(res, 201, { label: mutate(d => createLabel(d, body)) });
    }
    if (what === 'labels' && parts.length === 2) {
      allow('PATCH', 'DELETE');
      if (method === 'DELETE') return json(res, 200, { removed: mutate((d, p, today, t, views) => deleteLabel(d, key, t, views)) });
      const body = await readJson(req, 'label');
      return json(res, 200, { label: mutate(d => changeLabel(d, key, body)) });
    }
    if (what === 'priorities' && parts.length === 1) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, { priorities: listPriorities(needState().data) });
      const body = await readJson(req, 'priority');
      return json(res, 201, { priority: mutate(d => addPriority(d, body)) });
    }
    if (what === 'priorities' && parts.length === 2) {
      allow('PATCH', 'DELETE');
      if (method === 'DELETE') {
        const replace = url.searchParams.get('replace') ?? undefined;
        return json(res, 200, { moved: mutate((d, p, today, t, views) => deletePriority(d, key, replace, t, views)) });
      }
      const body = await readJson(req, 'priority');
      return json(res, 200, { priority: mutate(d => patchPriority(d, key, body)) });
    }
    if (what === 'tasks' && parts.length === 1) {
      allow('GET', 'POST');
      if (method === 'GET') {
        const s = needState();
        // ?moved=1 lists the tasks moved to closed.json instead, with the same filters.
        const moved = url.searchParams.get('moved');
        const params = new URLSearchParams(url.searchParams);
        params.delete('moved');
        const data = moved ? { ...s.data, tasks: closed.tasks, comments: closed.comments } : s.data;
        return json(res, 200, { tasks: listTasks(data, s.prefs, params, localIso(now())) });
      }
      const body = await readJson(req, 'task');
      return json(res, 201, { task: mutate((d, p, today, t) => createTask(d, p, today, body, t)) });
    }
    if (what === 'tasks' && parts[2] === 'subtasks' && parts.length === 3) {
      allow('POST');
      const body = await readJson(req, 'subtask');
      return json(res, 201, { subtask: mutate((d, p, today, t) => addSubtask(d, key, body, t)) });
    }
    if (what === 'tasks' && parts[2] === 'subtasks' && parts.length === 4) {
      allow('PATCH', 'DELETE');
      if (method === 'DELETE') return json(res, 200, { subtask: mutate((d, p, today, t) => deleteSubtask(d, key, parts[3], t)) });
      const body = await readJson(req, 'subtask');
      return json(res, 200, { subtask: mutate((d, p, today, t) => patchSubtask(d, key, parts[3], body, t)) });
    }
    if (what === 'tasks' && parts[2] === 'deps' && parts.length === 3) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, listDeps(taskView(key), key));
      const body = await readJson(req, 'dependency');
      return json(res, 201, { deps: mutate((d, p, today, t) => addDep(d, key, body, t)) });
    }
    if (what === 'tasks' && parts[2] === 'deps' && parts.length === 4) {
      allow('DELETE');
      return json(res, 200, { deps: mutate((d, p, today, t) => removeDep(d, key, parts[3], t)) });
    }
    if (what === 'tasks' && parts[2] === 'pr-link' && parts.length === 3) {
      allow('POST');
      const url = validatePrLink(await readJson(req, 'PR link'));
      const data = needState().data;
      const live = findStored(data, key);
      const existing = live && existingPrLink(data, live, url);
      if (existing) {
        rollDue();
        return json(res, 200, { comment: existing, created: false });
      }
      const result = mutate((d, p, today, t) => linkPr(d, findTask(d, key), url, t));
      return json(res, result.created ? 201 : 200, result);
    }
    if (what === 'tasks' && parts[2] === 'comments' && parts.length === 3) {
      allow('GET', 'POST');
      if (method === 'GET') return json(res, 200, { comments: listComments(taskView(key), key) });
      const body = await readJson(req, 'comment');
      return json(res, 201, { comment: mutate((d, p, today, t) => addComment(d, key, body, t)) });
    }
    if (what === 'tasks' && parts[2] === 'comments' && parts.length === 4) {
      allow('PATCH', 'DELETE');
      if (method === 'DELETE') return json(res, 200, { comment: mutate(d => deleteComment(d, key, parts[3])) });
      const body = await readJson(req, 'comment');
      return json(res, 200, { comment: mutate((d, p, today, t) => editComment(d, key, parts[3], body, t)) });
    }
    if (what === 'tasks' && parts.length === 2) {
      allow('GET', 'PATCH', 'DELETE');
      if (method === 'GET') return json(res, 200, { task: findTask(taskView(key), key) });
      if (method === 'DELETE') {
        if (url.searchParams.get('purge')) return json(res, 200, { task: mutate(d => purgeTask(d, key)) });
        return json(res, 200, { task: mutate((d, p, today, t) => archiveTask(d, key, t)) });
      }
      const body = await readJson(req, 'task');
      const { task, next } = mutate((d, p, today, t) => patchTask(d, p, today, key, body, t));
      return json(res, 200, next ? { task, next } : { task });
    }
    throw new ApiError(404, 'not found');
  }

  function handleStatic(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
    let rel;
    try {
      rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      rel = '/';
    }
    let file = path.join(distDir, rel);
    const inside = file === distDir || file.startsWith(distDir + path.sep);
    if (!inside || !isFile(file)) file = path.join(distDir, 'index.html');
    if (!isFile(file)) return json(res, 404, { error: 'not built: run npm run build' });
    // Vite puts content-hashed files under assets/, so they never change; everything else revalidates.
    const hashed = file.startsWith(path.join(distDir, 'assets') + path.sep);
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'content-security-policy': CSP,
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  /* Stored images, open like /api/state so an <img> in a comment can load them. Only names storeFile could have
     written are looked up, so nothing else beside the state can be read through here. */
  function handleFile(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD');
      return json(res, 405, { error: 'method not allowed' });
    }
    const name = url.pathname.slice('/files/'.length);
    const file = path.join(filesDir, name);
    if (!FILE_NAME.test(name) || !isFile(file)) return json(res, 404, { error: 'no such file' });
    // A name is its content, so it never changes; the CSP keeps the image inert if it is opened on its own.
    res.writeHead(200, {
      'content-type': FILE_TYPES[path.extname(name).slice(1)],
      'cache-control': 'public, max-age=31536000, immutable',
      'content-security-policy': "default-src 'none'",
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  /* What the GitHub sync has seen, in pr-seen.json beside the data file: the state each PR of a project repo was in at
     the PR finder's last look (`repos`), and the "<task id> <PR ref>" pairs the merge check has moved (`moved`). An
     unreadable file starts over, which only relinks. */
  const seenFile = path.join(path.dirname(dataFile), 'pr-seen.json');
  const readSeen = () => {
    try {
      return { repos: {}, ...JSON.parse(fs.readFileSync(seenFile, 'utf8')) };
    } catch {
      return { repos: {} };
    }
  };
  const writeSeen = seen => fs.writeFileSync(seenFile, JSON.stringify(seen));

  /* Moves each task in Review whose linked PR has merged to Done, with an Inbox item naming the PR, and returns their
     keys. index.js runs it every 5 minutes. A task is moved once per PR, remembered in pr-seen.json, so one put back
     in Review by hand stays there, across restarts too. Writes only when something moves. */
  async function closeMergedReviews() {
    if (!current) return [];
    let moved = new Set(readSeen().moved);
    const unseen = w => !moved.has(`${w.id} ${w.ref}`);
    const refs = [
      ...new Set(
        reviewPrs(current.state.data)
          .filter(unseen)
          .map(w => w.ref),
      ),
    ];
    if (!refs.length) return [];
    const states = await prStates(refs);
    // read again after the wait: the state may have moved on while GitHub answered
    moved = new Set(readSeen().moved);
    const merged = reviewPrs(current.state.data).filter(w => unseen(w) && states[w.ref] === 'merged');
    if (!merged.length) return [];
    const keys = asGitHub((d, p, today, t) =>
      merged.map(w => {
        changeTask(
          d,
          d.tasks.find(x => x.id === w.id),
          { status: 'done' },
          changeCtx(d, t),
        );
        (d.notifs ??= []).push({
          id: 'n' + rand(),
          type: 'update',
          by: d.actor,
          task: w.id,
          text: 'moved to Done',
          snippet: `${w.ref} merged`,
          at: t,
          read: false,
        });
        return w.key;
      }),
    );
    const seen = readSeen();
    seen.moved = [...new Set([...(seen.moved || []), ...merged.map(w => `${w.id} ${w.ref}`)])];
    writeSeen(seen);
    return keys;
  }

  /* The PR finder. For each project with a `repo`, lists the repo's recent PRs and links each one that names a task of
     the project (prKeysIn) with a "PR: <url>" comment. Against the state each PR was in at the last look, kept per
     repo in pr-seen.json beside the data file, a PR that opens moves its open tasks to Review and one closed unmerged
     is reported, each with an Inbox item (a merge is closeMergedReviews). The first look at a repo only links, so its
     old PRs move nothing. PRs from outside the repo (`outside`, from github.js) are only recorded. Returns what it did, one line each; writes the state only when something changed. */
  async function syncProjectPrs() {
    if (!current) return [];
    const repos = new Map();
    for (const p of current.state.data.projects) {
      if (p.repo && !p.archived) repos.set(p.repo, [...(repos.get(p.repo) || []), p.id]);
    }
    const done = [];
    for (const [repo, projectIds] of repos) {
      const list = await pulls(repo);
      if (!list) continue;

      // Recheck routing and apply this repo's results without yielding again.
      const data = current.state.data;
      const projects = data.projects.filter(p => projectIds.includes(p.id) && p.repo === repo && !p.archived);
      if (!projects.length) continue;

      const seen = readSeen();
      const before = seen.repos[repo];
      const work = [];
      for (const pr of list) {
        prStates.invalidateIfChanged?.(pr.ref, pr.state);
        // A PR from outside the repo is recorded below but never links, moves or reports a task.
        if (pr.outside) continue;
        const event = before ? prEvent(before[pr.ref], pr.state) : null;
        for (const project of projects) {
          for (const key of prKeysIn(pr, project.key)) {
            const t = data.tasks.find(x => x.key === key && x.project === project.id && !x.archived);
            if (!t) continue;
            const link = !existingPrLink(data, t, pr.url);
            const open = !['done', 'cancelled'].includes(t.status);
            if (link || (event && open)) work.push({ key, id: t.id, pr, link, event: open ? event : null });
          }
        }
      }
      if (work.length)
        done.push(
          ...asGitHub((d, p, today, t) =>
            work.flatMap(w => {
              const lines = [];
              const task = d.tasks.find(x => x.id === w.id);
              const notify = (text, snippet) =>
                (d.notifs ??= []).push({ id: 'n' + rand(), type: 'update', by: d.actor, task: w.id, text, snippet, at: t, read: false });
              if (w.link && linkPr(d, task, w.pr.url, t, { notify: false }).created) {
                lines.push(`linked ${w.key} to ${w.pr.ref}`);
              }
              if (w.event === 'opened') {
                const move = ['backlog', 'todo', 'progress'].includes(task.status);
                if (move) changeTask(d, task, { status: 'review' }, changeCtx(d, t));
                notify(move ? 'moved to Review' : 'PR opened', `${w.pr.ref} opened`);
                lines.push(`${w.key}: ${w.pr.ref} opened${move ? ', moved to Review' : ''}`);
              }
              if (w.event === 'closed') {
                notify('PR closed without merging', w.pr.ref);
                lines.push(`${w.key}: ${w.pr.ref} closed without merging`);
              }
              return lines;
            }),
          ),
        );
      seen.repos[repo] = Object.fromEntries(list.map(pr => [pr.ref, pr.state]));
      writeSeen(seen);
    }
    return done;
  }

  const server = http.createServer((req, res) => {
    let hostname;
    try {
      const host = req.headers.host;
      if (typeof host === 'string') {
        const parsed = new URL(`http://${host}`);
        if (!parsed.username && !parsed.password && parsed.pathname === '/' && !parsed.search && !parsed.hash) hostname = normalizeHostname(parsed.hostname);
      }
    } catch {
      // Invalid Host values are refused below.
    }
    if (!hostname || !trustedHosts.has(hostname)) return json(res, 403, { error: 'untrusted host' });
    let url;
    try {
      url = new URL(req.url, 'http://x');
    } catch {
      return json(res, 400, { error: 'invalid request target' });
    }
    const route =
      url.pathname === '/api/state'
        ? handleState
        : url.pathname.startsWith('/api/')
          ? handleApi
          : url.pathname.startsWith('/files/')
            ? handleFile
            : handleStatic;
    Promise.resolve(route(req, res, url)).catch(e => {
      if (e instanceof ApiError) return json(res, e.status, { error: e.message });
      console.error(e);
      if (!res.headersSent) json(res, 500, { error: 'internal error' });
      else res.end();
    });
  });
  server.closeMergedReviews = closeMergedReviews;
  server.syncProjectPrs = syncProjectPrs;
  server.moveClosedWork = moveClosedWork;
  return server;
}

function normalizeHostname(hostname) {
  return String(hostname)
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function readStoredFile(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Number.isInteger(j?.rev) || j.rev < 0) throw new Error('invalid stored revision');
    // Older saves could contain cycles. Keep them readable so pickup can report them and users can repair them.
    return { ...j, state: normalizeState(j.state, { allowDependencyCycles: true }) };
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`ignoring unreadable ${file}: ${e.message}`);
    return null;
  }
}

function writeStored(file, value, rotate) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  // Sync the data before the rename and the directory after it, or a power cut can leave an empty state.json.
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, JSON.stringify(value));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (rotate ?? fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
  fs.renameSync(tmp, file);
  const dir = fs.openSync(path.dirname(file), 'r');
  try {
    fs.fsyncSync(dir);
  } finally {
    fs.closeSync(dir);
  }
}
