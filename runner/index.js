import { homedir } from 'node:os';
import { join } from 'node:path';
import { sameLabel } from '../src/core/constants.js';
import { loadRepoEnv } from '../server/env.js';
import { queueTasks, readConfig, READY_LABEL } from './eligibility.js';

async function main() {
  const config = await readConfig(join(homedir(), '.gr8r', 'runner', 'config.json'));
  loadRepoEnv();
  const base = process.env.GR8R_URL || 'http://127.0.0.1:8787';
  const token = process.env.GR8R_TOKEN;
  if (!token) throw new Error('GR8R_TOKEN is required');

  async function api(route, body) {
    const res = await fetch(new URL(route, base), {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'x-gr8r-agent': 'Runner', ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${route} returned HTTP ${res.status}`);
    return res.json();
  }

  const { labels } = await api('/api/labels');
  if (!labels.some(label => sameLabel(label.id, READY_LABEL))) await api('/api/labels', { name: READY_LABEL, color: 'violet' });
  const { state } = await api('/api/state');
  const queue = await queueTasks(state.data, config, notice => api('/api/notifications', notice));
  console.log(JSON.stringify(queue.map(task => task.key)));
}

main().catch(error => {
  console.error(`gr8r-runner: ${error.message}`);
  process.exitCode = 1;
});
