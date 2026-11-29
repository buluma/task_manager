import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { linuxWorkerIdentity, readClaims, runClaimTick, withClaimLock } from './claims.js';
import { implementationAttemptId, runCodex, runLogPath, worktreePath } from './implementation.js';
import { runnerStatus } from './status.js';

const exec = promisify(execFile);
const cli = new URL('./index.js', import.meta.url);
const secret = 'fixture-secret-not-for-status';
const processFixture = { skip: process.platform !== 'linux' && 'requires Linux worker identity' };

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'gr8r-status-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, '.gr8r', 'runner');
  const claims = join(dir, 'claims.json');
  const state = join(dir, '..', 'state.json');
  const worktree = worktreePath(dir, implementationAttemptId({ runId: 'run-1', reviewRound: 0 }));
  const log = runLogPath(worktree);
  await mkdir(join(dir, 'runs'), { recursive: true });
  await writeFile(state, JSON.stringify({ tasks: [{ key: 'GR-1', description: secret }] }));
  await writeFile(join(dir, 'runner.env'), `GR8R_TOKEN=${secret}\n`);
  return { home, dir, claims, state, worktree, log, lock: `${claims}.lock` };
}

async function snapshot({ claims, state, dir, lock }) {
  return Promise.all([
    readdir(dir),
    ...[claims, state, lock].map(async file => {
      try {
        return [await readFile(file), (await stat(file, { bigint: true })).mtimeNs];
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }
    }),
  ]);
}

// `unchanged: false` is for a status call made while a live tick is still saving the claim; the other tests check that
// status itself writes nothing.
async function status(files, command = 'status', { unchanged = true } = {}) {
  const before = await snapshot(files);
  try {
    const { stdout, stderr } = await exec(process.execPath, [cli.pathname, command], {
      env: { ...process.env, HOME: files.home, GR8R_TOKEN: '', GR8R_RUNNER_GITHUB_TOKEN: secret },
    });
    assert.equal(stderr, '');
    return stdout;
  } finally {
    if (unchanged) assert.deepEqual(await snapshot(files), before);
  }
}

async function claimFixture(files, patch = {}) {
  const proc = await readFile('/proc/self/stat', 'utf8');
  const start = proc.slice(proc.lastIndexOf(')') + 2).split(' ')[19];
  const boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  const claim = {
    taskKey: 'GR-1',
    runId: 'run-1',
    phase: 'briefed',
    pending: 'implementing',
    prepared: true,
    startedAt: Date.now() - 90_000,
    activityAt: Date.parse('2026-01-02T03:04:05.000Z'),
    pid: process.pid,
    workerIdentity: `${boot}:${start}`,
    reviewRound: 0,
    worktree: files.worktree,
    ...patch,
  };
  await writeFile(files.claims, JSON.stringify({ t1: claim }));
  return claim;
}

test('status reports idle without a claim and is listed in help', async t => {
  const files = await fixture(t);
  assert.match(await status(files), /Status: idle/);
  assert.match(await status(files, '--help'), /status/);
});

test('status reports an active attempt, stage, elapsed time, activity and log', processFixture, async t => {
  const files = await fixture(t);
  await claimFixture(files);
  await writeFile(files.log, 'fixture output');
  const output = await status(files);
  assert.match(output, /Status: active/);
  assert.match(output, /Task: GR-1/);
  assert.match(output, /Run ID: run-1/);
  assert.match(output, /Stage: implementing/);
  assert.match(output, /Elapsed: \d+s/);
  assert.ok(Number(output.match(/Elapsed: (\d+)s/)[1]) >= 90);
  assert.match(output, /Last activity: 2026-01-02T03:04:05.000Z/);
  assert.ok(output.includes(`Log: ${files.log}`));
});

test('status reports a missing worker and a stale identity as interrupted', processFixture, async t => {
  const files = await fixture(t);
  for (const patch of [{ pid: 2 ** 31 - 1 }, { workerIdentity: 'stale' }]) {
    await claimFixture(files, patch);
    const output = await status(files);
    assert.match(output, /Status: interrupted/);
    assert.doesNotMatch(output, /^Log:/m);
  }
});

test('status reports in-process stages as active while the tick holds the lock', processFixture, async t => {
  const files = await fixture(t);
  await withClaimLock(files.claims, async () => {
    for (const patch of [
      { phase: 'claimed', pending: 'briefed', pid: null, workerIdentity: null },
      { phase: 'implementing', pending: 'reviewing', workerIdentity: 'stale' },
    ]) {
      await claimFixture(files, patch);
      const output = await status(files);
      assert.match(output, /Status: active/);
      assert.ok(output.includes(`Stage: ${patch.pending}`));
    }
  });
  assert.match(await status(files), /Status: interrupted/);
});

test('status ignores stale lock holder metadata after PID reuse or exit', processFixture, async t => {
  const files = await fixture(t);
  await claimFixture(files, { phase: 'claimed', pending: 'briefed', pid: null, workerIdentity: null });
  for (const holder of [
    { pid: process.pid, workerIdentity: 'stale' },
    { pid: 2 ** 31 - 1, workerIdentity: await linuxWorkerIdentity(process.pid) },
  ]) {
    await writeFile(files.lock, JSON.stringify(holder));
    assert.match(await status(files), /Status: interrupted/);
  }
});

test('status accepts a legacy claim and reports unknown activity', processFixture, async t => {
  const files = await fixture(t);
  await claimFixture(files, { activityAt: undefined, taskKey: undefined });
  const output = await status(files);
  assert.match(output, /Status: active/);
  assert.match(output, /Last activity: unknown/);
});

test('worker output advances persisted activity after the log fills', { timeout: 10_000 }, async t => {
  const files = await fixture(t);
  const { worktree } = files;
  const release = join(files.dir, 'release-worker');
  const worker = join(files.dir, 'systemd-run');
  await mkdir(worktree, { recursive: true });
  // The fixture replaces the launcher. It exercises the real stdout capture without systemd or Bubblewrap.
  await writeFile(
    worker,
    `#!${process.execPath}
const fs = require('node:fs');
process.stdin.resume();
process.stdout.write(Buffer.alloc(1024 * 1024, 'x'), () => {
  const start = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - start > 5000) process.exit(2);
    if (!fs.existsSync(${JSON.stringify(release)})) return;
    clearInterval(timer);
    process.stdout.write('after truncation', () => { process.exitCode = 3; });
  }, 10);
});
`,
    { mode: 0o700 },
  );
  const originalPath = process.env.PATH;
  process.env.PATH = `${files.dir}:${originalPath}`;
  t.after(() => {
    process.env.PATH = originalPath;
  });
  const task = { id: 't1', key: 'GR-1' };
  await writeFile(
    files.claims,
    JSON.stringify({
      t1: { runId: 'run-1', phase: 'briefed', pending: null, startedAt: 1, pid: null, prepared: true, worktree: null, reviewRound: 0 },
    }),
  );
  const notices = [];
  const tick = runClaimTick(files.claims, {
    tasks: [task],
    stages: { implementing: { start: (_claim, checkpoint) => runCodex({ worktree, codexBin: worker, brief: 'fixture', checkpoint }) } },
    notify: notice => notices.push(notice),
  });
  const outcome = tick.catch(error => error);
  let firstLog;
  for (let i = 0; i < 200; i++) {
    firstLog = await readFile(files.log, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    if (firstLog.endsWith('[Codex output truncated]\n')) break;
    await delay(10);
  }
  assert.match(firstLog, /\[Codex output truncated\]/);
  // The worker is still running here, and its tick saves activity while status reads.
  const output = await status(files, 'status', { unchanged: false });
  assert.ok(output.includes(`Log: ${files.log}`));
  assert.doesNotMatch(output, /Codex output truncated/);
  const before = (await readClaims(files.claims)).t1.activityAt;
  const releaseAt = Date.now();
  await delay(20);
  await writeFile(release, '');
  const finished = await outcome;
  assert.equal(finished.phase, 'failed');
  assert.equal(notices.length, 1);
  assert.match(notices[0].snippet, /exited with 3/);
  assert.ok(notices[0].snippet.endsWith(files.log));
  const { activityAt } = (await readClaims(files.claims)).t1;
  assert.ok(activityAt > before && activityAt > releaseAt);
  assert.equal(await readFile(files.log, 'utf8'), firstLog);
});

test('steady worker output saves activity at most once per interval and saves the last activity on exit', { timeout: 10_000 }, async t => {
  const files = await fixture(t);
  const { worktree } = files;
  const worker = join(files.dir, 'systemd-run');
  await mkdir(worktree, { recursive: true });
  // Output every 10 ms for about 600 ms, then exit shortly after the last chunk.
  await writeFile(
    worker,
    `#!${process.execPath}
process.stdin.resume();
let n = 0;
const timer = setInterval(() => {
  process.stdout.write('chunk\\n');
  if (++n < 60) return;
  clearInterval(timer);
  setTimeout(() => process.exit(3), 50);
}, 10);
`,
    { mode: 0o700 },
  );
  const originalPath = process.env.PATH;
  process.env.PATH = `${files.dir}:${originalPath}`;
  t.after(() => {
    process.env.PATH = originalPath;
  });
  const saves = [];
  const checkpoint = async ({ activityAt }) => {
    if (activityAt === undefined) return;
    saves.push(activityAt);
    await delay(5);
  };
  const error = await runCodex({ worktree, codexBin: worker, brief: 'fixture', checkpoint, activityIntervalMs: 200 }).catch(error => error);
  const exitedAt = Date.now();
  assert.match(error.message, /exited with 3/);
  // About 600 ms of output at a 200 ms interval: the first save, a few interval saves and the final one.
  assert.ok(saves.length >= 2 && saves.length <= 6, `expected 2 to 6 activity saves, got ${saves.length}`);
  assert.ok(saves.at(-1) >= exitedAt - 150, 'the last output before exit is saved');
});

test('status excludes transcript, environment and other claim content', processFixture, async t => {
  const files = await fixture(t);
  await claimFixture(files, { transcript: secret, brief: { scope: secret } });
  await writeFile(files.log, secret);
  const output = await status(files);
  assert.match(output, /Status: active/);
  assert.ok(!output.includes(secret));
});

test('status leaves final claim and task state bytes and mtimes intact', async t => {
  const files = await fixture(t);
  await writeFile(
    files.claims,
    JSON.stringify({
      t1: { runId: 'run-1', phase: 'done', pending: null, startedAt: 1, pid: null, prepared: true, worktree: null, reviewRound: 0 },
    }),
  );
  assert.match(await status(files), /Status: idle/);
});

test('status reports a manual publishing handoff and its full approved commit', async t => {
  const { dir, claims } = await fixture(t);
  const commit = 'a'.repeat(40);
  await writeFile(
    claims,
    JSON.stringify({
      t1: {
        taskKey: 'GR-1',
        runId: 'run-1',
        phase: 'handoff',
        pending: null,
        startedAt: 1,
        pid: null,
        prepared: true,
        worktree: null,
        reviewRound: 0,
        implementation: { commit },
        review: { verdict: 'approve', commit },
      },
    }),
  );
  const output = await runnerStatus(dir, claims);
  assert.match(output, /^Status: handoff/m);
  assert.match(output, /^Task: GR-1/m);
  assert.match(output, new RegExp(`^Commit: ${commit}$`, 'm'));
  assert.doesNotMatch(output, /interrupted/);
});
