import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { MAX_SNIPPET } from '../server/notifications.js';
import { validModels } from './routing.js';

const PHASES = ['claimed', 'briefed', 'implementing', 'reviewing', 'approved', 'published', 'done'];
const nextPhase = phase => PHASES[PHASES.indexOf(phase) + 1];
const final = claim => claim.phase === 'done' || claim.phase === 'failed' || claim.phase === 'handoff';
export const activeClaim = claims => Object.entries(claims).find(([, claim]) => !final(claim));

function escalationSnippet(notes, runId) {
  const suffix = `… See run ${runId} in claims.json.`;
  const limit = MAX_SNIPPET - suffix.length;
  const text = notes.trim().toWellFormed();
  if (text.length <= limit) return text + suffix;
  // Drop the incomplete word, including any partial surrogate pair at the end of the slice.
  const excerpt = text.slice(0, limit);
  const boundary = /\s/u.test(text[limit]) ? limit : excerpt.search(/\s\S*$/u);
  return (boundary < 0 ? '' : excerpt.slice(0, boundary).trimEnd()) + suffix;
}

function implementationFailureMessage(error) {
  const message = String(error?.message ?? error) || 'Implementation failed.';
  const limit = 500;
  if (message.length <= limit) return message;
  // Keep the log reference that implementation errors append after the diagnostic.
  const logMarker = '. See ';
  const logStart = message.lastIndexOf(`${logMarker}/`);
  if (logStart < 0) return `${message.slice(0, limit - 1)}…`;
  const diagnostic = message.slice(0, logStart);
  const path = message.slice(logStart + logMarker.length);
  const diagnosticLength = Math.min(diagnostic.length, 80);
  const pathLimit = limit - logMarker.length - diagnosticLength;
  if (path.length > pathLimit) return `${diagnostic.slice(0, diagnosticLength)}${logMarker}…${path.slice(1 - pathLimit)}`;
  return `${diagnostic.slice(0, limit - logMarker.length - path.length - 1)}…${logMarker}${path}`;
}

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
    (claim.workerIdentity == null || typeof claim.workerIdentity === 'string') &&
    (claim.pending === null || (!final(claim) && claim.pending === nextPhase(claim.phase))) &&
    (claim.models === undefined || validModels(claim.models))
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
    try {
      const holder = { pid: process.pid, workerIdentity: await linuxWorkerIdentity(process.pid) };
      await lock.truncate(0);
      await lock.writeFile(JSON.stringify(holder));
      return await tick();
    } finally {
      await lock.truncate(0);
    }
  } finally {
    await lock.close();
  }
}

export async function hasLiveClaimLock(file) {
  let lock;
  try {
    lock = await open(`${file}.lock`, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  let holder;
  try {
    holder = JSON.parse(await lock.readFile('utf8'));
  } catch (error) {
    // Older runners leave the file empty. A tick can also be writing or clearing it.
    if (error instanceof SyntaxError) return false;
    throw error;
  } finally {
    await lock.close();
  }
  const { pid, workerIdentity } = holder ?? {};
  return Number.isSafeInteger(pid) && pid > 0 && typeof workerIdentity === 'string' && (await linuxWorkerIdentity(pid)) === workerIdentity;
}

export async function linuxWorkerIdentity(pid) {
  let stat;
  try {
    stat = await readFile(`/proc/${pid}/stat`, 'utf8');
  } catch (error) {
    if (['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code)) return null;
    throw error;
  }
  // The second field is a parenthesized command name and can contain whitespace and closing parentheses.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const startTime = fields[19]; // Field 22, counted from field 3 after the command.
  if (fields[0] === 'Z' || fields[0] === 'X' || !/^\d+$/.test(startTime)) return null;
  const bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  return `${bootId}:${startTime}`;
}

// The persisted phase is the last completed stage. A pending stage may already have started even when its
// PID is missing, so only its recovery handler may advance it. An absent result means evidence is missing.
export async function runClaimTick(
  file,
  { tasks = [], queue, prepare, stages = {}, notify, notifyReview = notify, commentReview, identifyWorker = linuxWorkerIdentity },
) {
  const claims = await readClaims(file);
  let active = activeClaim(claims);
  if (!active) {
    const [candidate] = await queue();
    if (!candidate) return null;
    const startedAt = Date.now();
    const claim = {
      runId: randomUUID(),
      taskKey: candidate.key,
      pid: null,
      workerIdentity: null,
      worktree: null,
      startedAt,
      activityAt: startedAt,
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
    const previousActivity = Number.isSafeInteger(claim.activityAt) ? claim.activityAt : 0;
    const activityAt = Math.max(previousActivity, patch.activityAt ?? Date.now());
    claim = { ...claim, ...patch, activityAt, taskKey: task?.key ?? claim.taskKey };
    if (!validClaim(claim)) throw new Error('Invalid runner claim checkpoint');
    claims[id] = claim;
    await writeClaims(file, claims);
    return claim;
  }

  async function fail(failure, reviewEscalation = false, snippet = failure) {
    if (task) {
      const send = reviewEscalation ? notifyReview : notify;
      await send({
        task: task.key,
        type: 'needs',
        text: reviewEscalation ? 'Claude needs your input' : 'Agent run needs recovery',
        snippet,
        dedupeKey: claim.runId,
      });
    }
    return save({ phase: 'failed', pending: null, pid: null, workerIdentity: null, failure, ...(reviewEscalation && { escalationPending: false }) });
  }

  async function finishEscalation() {
    if (task) await commentReview?.(task.key, claim.runId, claim.failure);
    return fail(claim.failure, true, escalationSnippet(claim.failure, claim.runId));
  }

  if (claim.escalationPending) return finishEscalation();
  if (claim.pending && claim.pid && claim.workerIdentity && (await identifyWorker(claim.pid)) === claim.workerIdentity) return claim;
  if (!task) return fail('The claimed task no longer exists.');
  if (!claim.prepared) {
    const blocker = await prepare(task, claim);
    if (blocker) return fail(blocker);
    await save({ prepared: true });
  }

  const phase = claim.pending ?? nextPhase(claim.phase);
  const stage = stages[phase];
  const complete = async ({ escalate, runnerFailure, retry, ...patch }) => {
    if (runnerFailure) return fail(runnerFailure);
    if (escalate) {
      // Keep the decision if posting the comment or notification is interrupted.
      await save({ failure: escalate, escalationPending: true });
      return finishEscalation();
    }
    const settled = { ...patch, phase, pending: null, pid: null, workerIdentity: null, ...(claim.retryState && { retryState: null }) };
    if (retry && phase === 'reviewing') {
      return save({ ...settled, phase: 'briefed', reviewRound: claim.reviewRound + 1, worktree: null, attemptBase: null });
    }
    return save(settled);
  };
  if (stage?.retryLimit) {
    // Briefing and review have no implementation worker and may repeat safely. Persist dispatch before calling either.
    const previous = claim.retryState;
    const retries = previous?.attempts || 0;
    if (retries >= stage.retryLimit) return fail(previous.error);
    await save({ pending: phase, retryState: { attempts: retries + 1, error: previous?.error || `Interrupted during ${phase}.` } });
    let result;
    try {
      result = await stage.start(claim, context => save({ context }), task);
    } catch (error) {
      const snippet = `Runner could not complete ${phase}: ${error.message}`.slice(0, 500);
      await save({ retryState: { attempts: retries + 1, error: snippet } });
      if (retries + 1 >= stage.retryLimit) return fail(snippet);
      return claim;
    }
    return complete(result);
  }
  if (claim.pending) {
    if (phase === 'implementing' && claim.failure) return fail(claim.failure);
    const recovered = await stage?.recover?.(claim, task);
    if (recovered) return complete(recovered);
    return fail(`Run ${claim.runId} was interrupted during ${phase}. Review its saved work before retrying.`);
  }
  if (!stage && claim.phase === 'approved') {
    const { commit, worktree } = claim.implementation;
    // Sending before saving lets the next tick retry a lost response with the same Inbox dedupe key.
    await notify({
      task: task.key,
      type: 'needs',
      text: 'Approved commit ready for manual publishing',
      snippet:
        `Publish approved commit ${commit} manually. See claims.json for the review verdict, notes and test results. The approved checkout is at ${worktree}.`.slice(
          0,
          500,
        ),
      dedupeKey: claim.runId,
    });
    return save({ phase: 'handoff', pending: null, pid: null, workerIdentity: null });
  }
  if (!stage) return claim;
  await save({ pending: phase });
  let result;
  try {
    result = await stage.start(
      claim,
      async ({ pid, worktree, baseCommit, reviewRound, activityAt }) =>
        save({
          ...(pid !== undefined && { pid, workerIdentity: pid === null ? null : await identifyWorker(pid) }),
          ...(worktree !== undefined && { worktree }),
          ...(baseCommit !== undefined && { attemptBase: baseCommit }),
          ...(reviewRound !== undefined && { reviewRound }),
          ...(activityAt !== undefined && { activityAt }),
        }),
      task,
    );
  } catch (error) {
    if (phase !== 'implementing') throw error;
    const failure = implementationFailureMessage(error);
    // Record the failure before notifying so a later tick cannot recover a failed candidate.
    await save({ failure, pid: null, workerIdentity: null });
    return fail(failure);
  }
  return result ? complete(result) : claim;
}

const CHAIN_BUDGET_MS = 30 * 60_000;

// runClaimTick finishes at most one stage and checkpoints it. Running the next stage in the same tick removes the wait for the
// next timer, and restart recovery is unchanged because every stage is still saved before the next one starts. Stop when nothing
// moved (a worker still running, a failed attempt whose retries should wait for later ticks, or a stage that is not configured),
// when the run is over, or once the budget is spent, so a tick, and a deploy waiting for it, stays bounded. `input` is called
// before each stage so the stage sees the workspace as the previous one left it. When it returns `{ paused: true }` (the
// workspace-wide pause, src/core/runner.js) the tick stops there: nothing is claimed and no stage starts, a stage that
// already ran has been saved, and the active claim, returned as is, continues once the pause is lifted.
export async function runClaimStages(file, input, { budgetMs = CHAIN_BUDGET_MS, now = Date.now } = {}) {
  const started = now();
  for (;;) {
    const [, before] = activeClaim(await readClaims(file)) ?? [];
    const next = await input();
    if (next.paused) return before ?? null;
    const claim = await runClaimTick(file, next);
    if (!claim || final(claim)) return claim;
    const moved = !before || claim.runId !== before.runId || claim.phase !== before.phase || claim.reviewRound !== before.reviewRound;
    if (!moved || now() - started >= budgetMs) return claim;
  }
}
