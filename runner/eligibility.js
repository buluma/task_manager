import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { sameLabel } from '../src/core/constants.js';
import { repoName } from '../src/core/projects.js';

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

function blocker(task, projects, tasks, config) {
  if (task.archived) return 'Restore the task before pickup.';
  if (task.status !== 'todo') return 'Move the task to Todo if it is ready for pickup.';
  if ((task.deps || []).some(id => !['done', 'cancelled'].includes(tasks.get(id)?.status))) return 'Close or resolve the task’s dependencies before pickup.';
  const project = projects.get(task.project);
  if (!project || project.archived) return 'Move the task to an active project before pickup.';
  if (project.agentPickup !== true) return 'Enable agent pickup in the project settings.';
  if (!project.repo || config[project.key]?.repo?.toLowerCase() !== project.repo.toLowerCase())
    return 'Confirm the GitHub repository and match it to the project entry in the runner allowlist.';
  return null;
}

export async function queueTasks(data, config, notify) {
  const projects = new Map(data.projects.map(project => [project.id, project]));
  const tasks = new Map(data.tasks.map(task => [task.id, task]));
  const queue = [];
  for (const task of data.tasks) {
    if (!(task.labels || []).some(label => sameLabel(label, READY_LABEL))) continue;
    const snippet = blocker(task, projects, tasks, config);
    if (!snippet) {
      queue.push(task);
      continue;
    }
    // The persisted Inbox item deduplicates by stable task ID, even if a response is lost or the task changes keys.
    await notify({ task: task.key, type: 'needs', text: 'Agent pickup needs attention', snippet, dedupeKey: 'runner-eligibility' });
  }
  return queue;
}
