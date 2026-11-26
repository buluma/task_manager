import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

const PHASES = ['claimed', 'briefed', 'implementing', 'reviewing', 'approved', 'published', 'done'];
const nextPhase = phase => PHASES[PHASES.indexOf(phase) + 1];
const final = claim => claim.phase === 'done' || claim.phase === 'failed';

function validClaim(claim) {
  return (
    claim &&
    typeof claim.runId === 'string' &&
    (final(claim) || PHASES.includes(claim.phase)) &&
    typeof claim.prepared === 'boolean' &&
    Number.isSafeInteger(claim.startedAt) &&
    Number.isSafeInteger(claim.reviewRound) &&
    claim.reviewRound >= 0 &&
    (claim.worktree === null || typeof claim.worktree === 'string') &&
    (claim.pid === null || (Number.isSafeInteger(claim.pid) && claim.pid > 0)) &&
    (claim.pending === null || (!final(claim) && claim.pending === nextPhase(claim.phase)))
  );
}

export async function readClaims(file) {
  let claims;
  try {
    claims = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  if (!claims || typeof claims !== 'object' || Array.isArray(claims) || !Object.values(claims).every(validClaim)) throw new Error('Invalid runner claims file');
  if (Object.values(claims).filter(claim => !final(claim)).length > 1) throw new Error('Multiple active runner claims');
  return claims;
}

export async function writeClaims(file, claims) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(claims));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, file);
    const directory = await open(dirname(file), 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await unlink(tmp).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

// flock locks the inherited open file description. The parent keeps it open for the tick, and the kernel
// releases it even if the runner is killed. Keep the lock file in place so contenders use the same inode.
export async function withClaimLock(file, tick) {
  const lock = await open(`${file}.lock`, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const result = spawnSync('flock', ['--nonblock', '--conflict-exit-code', '75', '3'], { stdio: ['ignore', 'ignore', 'pipe', lock.fd], encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status === 75) return;
    if (result.status !== 0) throw new Error(`Could not lock runner claims: ${result.stderr || result.signal}`);
    return await tick();
  } finally {
    await lock.close();
  }
}

function workerAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

// The persisted phase is the last completed stage. A pending stage may already have started even when its
// PID is missing, so only its recovery handler may advance it. An absent result means evidence is missing.
export async function runClaimTick(file, { tasks = [], queue, prepare, stages = {}, notify }) {
  const claims = await readClaims(file);
  let active = Object.entries(claims).find(([, claim]) => !final(claim));
  if (!active) {
    const claimedIds = new Set(Object.keys(claims));
    const candidate = (await queue(claimedIds)).find(task => !claimedIds.has(task.id));
    if (!candidate) return null;
    const claim = {
      runId: randomUUID(),
      pid: null,
      worktree: null,
      startedAt: Date.now(),
      reviewRound: 0,
      phase: 'claimed',
      pending: null,
      prepared: false,
    };
    Object.defineProperty(claims, candidate.id, { value: claim, writable: true, enumerable: true });
    await writeClaims(file, claims);
    active = [candidate.id, claim];
  }

  const [id, initial] = active;
  let claim = initial;
  const task = tasks.find(task => task.id === id);
  async function save(patch) {
    claim = { ...claim, ...patch };
    if (!validClaim(claim)) throw new Error('Invalid runner claim checkpoint');
    claims[id] = claim;
    await writeClaims(file, claims);
    return claim;
  }

  async function fail(snippet) {
    if (task) await notify({ task: task.key, type: 'needs', text: 'Agent run needs recovery', snippet, dedupeKey: claim.runId });
    return save({ phase: 'failed', pending: null, pid: null, failure: snippet });
  }

  if (claim.pending && workerAlive(claim.pid)) return claim;
  if (!task) return fail('The claimed task no longer exists.');
  if (!claim.prepared) {
    const blocker = await prepare(task, claim);
    if (blocker) return fail(blocker);
    await save({ prepared: true });
  }

  const phase = claim.pending ?? nextPhase(claim.phase);
  const stage = stages[phase];
  const complete = patch => save({ ...patch, phase, pending: null, pid: null });
  if (claim.pending) {
    const recovered = await stage?.recover?.(claim, task);
    if (recovered) return complete(recovered);
    return fail(`Run ${claim.runId} was interrupted during ${phase}. Review its saved work before retrying.`);
  }
  if (!stage) return claim;
  await save({ pending: phase });
  const result = await stage.start(
    claim,
    ({ pid, worktree, reviewRound }) =>
      save({ ...(pid !== undefined && { pid }), ...(worktree !== undefined && { worktree }), ...(reviewRound !== undefined && { reviewRound }) }),
    task,
  );
  return result ? complete(result) : claim;
}
