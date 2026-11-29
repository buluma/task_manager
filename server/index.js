import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadRepoEnv } from './env.js';
import { hostList, listenAll } from './listen.js';

loadRepoEnv();

/* Defaults to loopback. For tailnet access set GR8R_HOST to this machine's Tailscale IP (`tailscale ip -4`), or
   to a list with 127.0.0.1 as well when `tailscale serve` adds HTTPS in front (see listen.js); never 0.0.0.0, which
   would also expose it on the local network. */
const hosts = hostList(process.env.GR8R_HOST);
const port = Number(process.env.GR8R_PORT) || 8787;
const dataFile = process.env.GR8R_DATA || path.join(os.homedir(), '.gr8r', 'state.json');
const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

const token = process.env.GR8R_TOKEN || undefined;
const allowedHosts = (process.env.GR8R_ALLOWED_HOSTS || 'localhost,127.0.0.1,::1')
  .split(',')
  .map(host => host.trim())
  .filter(Boolean);
const githubToken = process.env.GR8R_GITHUB_TOKEN || undefined;
/* Tasks closed this many days ago move out of the synced state into closed.json beside it (closed.js). Unset, nothing
   moves; a value that is not a positive whole number is reported and also moves nothing. */
const closedEnv = process.env.GR8R_CLOSED_DAYS;
let closedDays;
if (closedEnv) {
  if (/^[1-9]\d*$/.test(closedEnv)) closedDays = Number(closedEnv);
  else console.error(`GR8R_CLOSED_DAYS must be a positive whole number of days, not "${closedEnv}": closed tasks will not be moved`);
}

const app = createApp({ dataFile, distDir, token, allowedHosts, githubToken, closedDays });
await listenAll(app, port, hosts);

/* The PR finder links PRs in each project's repo to the tasks they name and moves a task to Review when its PR opens;
   then tasks in Review move to Done when their linked PR merges (app.js). The PR list is fetched fresh each time, and a
   cached state that the list contradicts is dropped (github.js), so a merge is seen on the first check after it. */
const PR_SYNC_MS = 5 * 60e3;
const syncPrs = async () => {
  try {
    for (const line of await app.syncProjectPrs()) console.log(`PR finder: ${line}`);
    const keys = await app.closeMergedReviews();
    if (keys.length) console.log(`PR merged: moved ${keys.join(', ')} to Done`);
  } catch (e) {
    console.error(`PR sync failed: ${e.message}`);
  }
};
setInterval(syncPrs, PR_SYNC_MS);
syncPrs();

const CLOSED_MOVE_MS = 6 * 3600e3;
const moveClosed = () => {
  try {
    const keys = app.moveClosedWork();
    if (keys.length) console.log(`Closed: moved ${keys.length} tasks closed more than ${closedDays} days ago to closed.json: ${keys.join(', ')}`);
  } catch (e) {
    console.error(`Moving closed tasks failed: ${e.message}`);
  }
};
if (closedDays) {
  setInterval(moveClosed, CLOSED_MOVE_MS);
  moveClosed();
}

console.log(`gr8r listening on ${hosts.map(h => `http://${h}:${port}`).join(' and ')}, data in ${dataFile}${token ? ', API token required' : ''}`);
