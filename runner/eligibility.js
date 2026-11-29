import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { sameLabel } from '../src/core/constants.js';
import { depCycle } from '../src/core/deps.js';
import { scaleOf } from '../src/core/priorities.js';
import { repoName } from '../src/core/projects.js';
import { ROUTING_MODES } from './routing.js';

export const READY_LABEL = 'agent-ready';

export async function readConfig(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let contents;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.mode & 0o077) throw new Error('Runner config must be a regular file with no group or world access (use mode 600)');
    contents = await file.readFile('utf8');
  } finally {
    await file.close();
  }
  let config;
  try {
    config = JSON.parse(contents);
  } catch {
    throw new Error('Runner config must contain valid JSON');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Runner config must be an object keyed by project');
  for (const [key, entry] of Object.entries(config)) {
    if (
      entry?.toolchain !== undefined &&
      !['node', 'bun', 'cache'].every(field => typeof entry.toolchain?.[field] === 'string' && isAbsolute(entry.toolchain[field]))
    )
      throw new Error(`Invalid runner toolchain for ${key}: expected absolute node, bun and cache paths`);
    const postInstall = entry?.toolchain?.postInstall;
    if (postInstall !== undefined && (typeof postInstall !== 'string' || !postInstall.trim() || postInstall.length > 1000))
      throw new Error(`Invalid runner toolchain for ${key}: postInstall must be a non-empty command of at most 1000 characters`);
    if (entry?.routing !== undefined && !ROUTING_MODES.includes(entry.routing))
      throw new Error(`Invalid runner routing for ${key}: expected ${ROUTING_MODES.map(mode => `"${mode}"`).join(', ')}`);
    if (
      !/^[A-Z][A-Z0-9]{1,5}$/.test(key) ||
      !entry ||
      typeof entry.repo !== 'string' ||
      repoName(entry.repo) !== entry.repo ||
      !['clone', 'base', 'test'].every(field => typeof entry[field] === 'string' && entry[field].trim())
    )
      throw new Error(`Invalid runner config for ${key}: expected repo (OWNER/NAME), clone, base and test`);
  }
  return config;
}

function blocker(task, projects, config) {
  const project = projects.get(task.project);
  if (!project || project.archived) return 'Move the task to an active project before pickup.';
  if (project.agentPickup !== true) return 'Enable agent pickup in the project settings.';
  if (!project.repo || config[project.key]?.repo?.toLowerCase() !== project.repo.toLowerCase())
    return 'Confirm the GitHub repository and match it to the project entry in the runner allowlist.';
  return null;
}

const ready = task => !task.archived && task.status === 'todo' && (task.labels || []).some(label => sameLabel(label, READY_LABEL));

const closed = task => task.status === 'done' || task.status === 'cancelled';

export async function queueTasks(data, config, notify) {
  const projects = new Map(data.projects.map(project => [project.id, project]));
  const tasks = new Map(data.tasks.map(task => [task.id, task]));
  const openTasks = new Map([...tasks].filter(([, task]) => !closed(task)));
  const reportedCycles = new Set();
  const queue = [];
  for (const task of data.tasks) {
    if (!ready(task)) continue;
    const dependencies = (task.deps || []).map(id => tasks.get(id));
    const missing = dependencies.some(dependency => !dependency);
    const open = missing ? [] : dependencies.filter(dependency => !closed(dependency));
    if (open.length) {
      let cycle;
      for (const dependency of open) {
        cycle = depCycle(data, task, dependency.id, openTasks);
        if (cycle) break;
      }
      if (cycle) {
        // Rotate the path to start at the same ready task regardless of which member encountered it.
        const anchor = cycle.filter(id => ready(tasks.get(id))).sort()[0];
        const start = cycle.indexOf(anchor);
        const path = [...cycle.slice(start), ...cycle.slice(0, start)];
        const signature = JSON.stringify(path);
        if (!reportedCycles.has(signature)) {
          reportedCycles.add(signature);
          const names = [...path, anchor].map(id => tasks.get(id).key).join(' → ');
          await notify({
            task: tasks.get(anchor).key,
            type: 'needs',
            text: 'Agent pickup is blocked by a dependency cycle',
            snippet: `Remove a dependency to unblock pickup. Cycle: ${names}`.slice(0, 500),
            dedupeKey: 'runner-dependency-cycle',
          });
        }
        continue;
      }
      // A dependency the runner will take itself needs no one. Anything else, such as a PR left in Review, stalls this task
      // until someone acts, so say which dependencies and update the item whenever one of them moves.
      const waitingOn = open.filter(dependency => dependency.archived || !ready(dependency));
      if (waitingOn.length) {
        const list = waitingOn.map(dependency => `${dependency.key} (${dependency.archived ? 'archived' : dependency.status})`).join(', ');
        const snippet = `Waiting for ${list} before pickup. Finish, merge or cancel ${waitingOn.length > 1 ? 'them' : 'it'}, or remove the dependency.`;
        await notify({
          task: task.key,
          type: 'needs',
          text: 'Agent pickup is waiting on a dependency',
          snippet: snippet.slice(0, 500),
          dedupeKey: 'runner-waiting',
        });
      }
      continue;
    }
    const snippet = missing ? 'Remove or replace the missing task dependency before pickup.' : blocker(task, projects, config);
    if (!snippet) {
      queue.push(task);
      continue;
    }
    // The persisted Inbox item deduplicates by stable task ID, even if a response is lost or the task changes keys.
    await notify({ task: task.key, type: 'needs', text: 'Agent pickup needs attention', snippet, dedupeKey: 'runner-eligibility' });
  }
  // The runner has one slot, so the order decides what waits: highest priority weight from the workspace's own scale
  // (a level missing from it counts as 0), then the earliest due date (none last), then the oldest task.
  const weights = new Map(scaleOf(data).map(level => [level.id, level.w]));
  const weight = task => weights.get(task.priority) ?? 0;
  const due = task => task.due || '9999-12-31';
  return queue.sort((a, b) => weight(b) - weight(a) || due(a).localeCompare(due(b)) || (a.created ?? 0) - (b.created ?? 0));
}
