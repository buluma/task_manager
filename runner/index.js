import { homedir } from 'node:os';
import { join } from 'node:path';
import { sameLabel } from '../src/core/constants.js';
import { runnerPaused } from '../src/core/runner.js';
import { loadRepoEnv } from '../server/env.js';
import { runClaimStages, withClaimLock } from './claims.js';
import { queueTasks, readConfig, READY_LABEL } from './eligibility.js';
import { MAX_REQUEST_LIMIT } from './inference.js';
import { createPublishRouter, publishRepos } from './publish.js';
import { createClaude, createReviewStages, postEscalationComment } from './review.js';
import { readRoutes } from './routing.js';
import { runnerStatus } from './status.js';

const help = `Usage: node runner/index.js [status]
  (no command)  Run one pickup tick
  status        Show the runner's current claim and worker status (read-only)
  -h, --help    Show this help`;

async function main() {
  const dir = join(homedir(), '.gr8r', 'runner');
  const claims = join(dir, 'claims.json');
  const args = process.argv.slice(2);
  if (args.length === 1 && ['-h', '--help', 'help'].includes(args[0])) return console.log(help);
  if (args.length === 1 && args[0] === 'status') {
    try {
      console.log(await runnerStatus(dir, claims));
    } catch {
      throw new Error('Could not read runner status');
    }
    return;
  }
  if (args.length) throw new Error('Unknown command. See --help.');
  const config = await readConfig(join(dir, 'config.json'));
  loadRepoEnv();
  const base = process.env.GR8R_URL || 'http://127.0.0.1:8787';
  const token = process.env.GR8R_TOKEN;
  if (!token) throw new Error('GR8R_TOKEN is required');

  const {
    GR8R_RUNNER_CLIPROXYAPI_API_KEY: apiKey,
    GR8R_RUNNER_CLAUDE_MODEL: claudeModel,
    GR8R_RUNNER_CODEX_MODEL: codexModel,
    GR8R_RUNNER_CODEX_BIN: codexBin,
    GR8R_RUNNER_GITHUB_REPO: publishRepo,
    GR8R_RUNNER_GITHUB_TOKEN: publishToken,
    GR8R_RUNNER_APP_URL: appUrl,
    GR8R_RUNNER_REQUEST_LIMIT: requestLimitText,
  } = process.env;
  // Unset means the relay's default (runner/inference.js).
  const requestLimit = requestLimitText?.trim() ? Number(requestLimitText) : undefined;
  if (requestLimit !== undefined && !(Number.isInteger(requestLimit) && requestLimit >= 1 && requestLimit <= MAX_REQUEST_LIMIT))
    throw new Error(`GR8R_RUNNER_REQUEST_LIMIT must be a whole number from 1 to ${MAX_REQUEST_LIMIT}`);
  const configured = [apiKey, claudeModel, codexModel, codexBin];
  if (configured.some(Boolean) && !configured.every(Boolean))
    throw new Error('Set the CLIProxyAPI key, Claude model, Codex model and native Codex path together');
  const claude = apiKey ? createClaude({ apiKey, model: claudeModel }) : null;
  const routes = claude ? await readRoutes() : null;
  // Only the publisher needs this credential. Keep it out of subprocess environments.
  delete process.env.GR8R_RUNNER_GITHUB_TOKEN;
  const repos = publishRepos(publishRepo, config);
  if (repos.length || publishToken) {
    if (!repos.length || !publishToken?.trim()) throw new Error('Set the runner GitHub repositories and their scoped token together');
    if (!claude) throw new Error('Publishing requires an enabled review loop');
  }

  async function api(route, body, method = body ? 'POST' : 'GET', agent = 'Runner') {
    const res = await fetch(new URL(route, base), {
      method,
      headers: { authorization: `Bearer ${token}`, 'x-gr8r-agent': agent, ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${route} returned HTTP ${res.status}`);
    return res.json();
  }

  // Each stage gets a fresh copy of the workspace, because the previous stage may have moved or commented on the task.
  const tickInput = async () => {
    const {
      state: { data },
    } = await api('/api/state');
    // The workspace-wide pause (src/core/runner.js), checked before each stage. Report the state once it changes: paused
    // here, at a stage boundary, and running on the first stage after a resume. A workspace never paused reports nothing.
    const paused = runnerPaused(data);
    const state = paused ? 'paused' : 'running';
    if (data.runner?.state !== state && (paused || data.runner?.state)) await api('/api/runner', { state }, 'PATCH');
    if (paused) return { paused: true };
    const runner = data.members.find(member => member.agent && member.name.toLowerCase() === 'runner');
    const codex = data.members.find(member => member.agent && member.name.toLowerCase() === 'codex');
    if (!runner || !codex) throw new Error('Register Runner and Codex as Gr8r agents before running pickup');
    const reviewer = data.members.find(member => member.agent && member.name.toLowerCase() === 'claude');
    if (claude && !reviewer) throw new Error('Register Claude as a Gr8r agent before enabling the review loop');
    const notify = notice => api('/api/notifications', notice);
    function routeFor(task) {
      const project = data.projects.find(project => project.id === task.project);
      const entry = project && config[project.key];
      if (task.archived || project?.archived || project?.agentPickup !== true) return;
      if (entry && typeof project.repo === 'string' && entry.repo.toLowerCase() === project.repo.toLowerCase())
        return { projectId: project.id, repo: entry.repo, config: entry };
    }
    const stages = claude
      ? createReviewStages({
          dir,
          claude,
          apiKey,
          codexModel,
          codexBin,
          requestLimit,
          routes,
          workspace: data,
          routeFor: task => (['todo', 'progress'].includes(task.status) ? routeFor(task) : undefined),
        })
      : {};
    if (publishToken) Object.assign(stages, createPublishRouter({ dir, repos, token: publishToken, appUrl, routeFor, api }));
    return {
      tasks: data.tasks,
      async queue() {
        const { labels } = await api('/api/labels');
        if (!labels.some(label => sameLabel(label.id, READY_LABEL))) await api('/api/labels', { name: READY_LABEL, color: 'violet' });
        return queueTasks(data, config, notify);
      },
      async prepare(task, claim) {
        const route = `/api/tasks/${encodeURIComponent(task.key)}`;
        if (task.archived || (task.status !== 'todo' && !(task.status === 'progress' && task.assignee === codex.id)))
          return 'The task changed after pickup. Review its status and assignment before retrying.';
        if (task.status !== 'progress') await api(route, { assignee: codex.id, status: 'progress' }, 'PATCH');
        const text = `run ${claim.runId} started`;
        const { comments } = await api(route + '/comments');
        if (!comments.some(comment => comment.by === runner.id && comment.text === text)) await api(route + '/comments', { text });
      },
      notify,
      commentReview: (task, runId, notes) => postEscalationComment(api, task, runId, notes, reviewer?.id),
      notifyReview: notice => api('/api/notifications', notice, 'POST', 'Claude'),
      stages,
    };
  };
  await withClaimLock(claims, () => runClaimStages(claims, tickInput));
}

main().catch(error => {
  console.error(`gr8r-runner: ${error.message}`);
  process.exitCode = 1;
});
