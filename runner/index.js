import { homedir } from 'node:os';
import { join } from 'node:path';
import { sameLabel } from '../src/core/constants.js';
import { loadRepoEnv } from '../server/env.js';
import { runClaimTick, withClaimLock } from './claims.js';
import { queueTasks, readConfig, READY_LABEL } from './eligibility.js';

async function main() {
  const dir = join(homedir(), '.gr8r', 'runner');
  const config = await readConfig(join(dir, 'config.json'));
  const claims = join(dir, 'claims.json');
  loadRepoEnv();
  const base = process.env.GR8R_URL || 'http://127.0.0.1:8787';
  const token = process.env.GR8R_TOKEN;
  if (!token) throw new Error('GR8R_TOKEN is required');

  async function api(route, body, method = body ? 'POST' : 'GET') {
    const res = await fetch(new URL(route, base), {
      method,
      headers: { authorization: `Bearer ${token}`, 'x-gr8r-agent': 'Runner', ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${route} returned HTTP ${res.status}`);
    return res.json();
  }

  await withClaimLock(claims, async () => {
    const {
      state: { data },
    } = await api('/api/state');
    const runner = data.members.find(member => member.agent && member.name.toLowerCase() === 'runner');
    const codex = data.members.find(member => member.agent && member.name.toLowerCase() === 'codex');
    if (!runner || !codex) throw new Error('Register Runner and Codex as Gr8r agents before running pickup');
    const notify = notice => api('/api/notifications', notice);
    await runClaimTick(claims, {
      tasks: data.tasks,
      async queue(claimedIds) {
        const { labels } = await api('/api/labels');
        if (!labels.some(label => sameLabel(label.id, READY_LABEL))) await api('/api/labels', { name: READY_LABEL, color: 'violet' });
        return queueTasks(data, config, notify, claimedIds);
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
    });
  });
}

main().catch(error => {
  console.error(`gr8r-runner: ${error.message}`);
  process.exitCode = 1;
});
