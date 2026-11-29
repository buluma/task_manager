import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, watch, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { linuxWorkerIdentity, readClaims, runClaimTick, withClaimLock } from './claims.js';
import { implementationAttemptId, runCodex, runLogPath, worktreePath } from './implementation.js';
import { runnerStatus } from './status.js';
import { waitForRelease } from './worker-fixture.js';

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

async function snapshot({ claims, state, dir, lock }, liveTick) {
  const files = [state, lock, join(dir, 'runner.env'), ...(liveTick ? [] : [claims])];
  return Promise.all([
    readdir(dir).then(entries => entries.filter(name => !liveTick || !/^claims\.json\.[\da-f-]{36}\.tmp$/.test(name)).sort()),
    ...files.map(async file => {
      try {
        return [await readFile(file), (await stat(file, { bigint: true })).mtimeNs];
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }
    }),
  ]);
}

// A live tick can replace claims.json and create a temporary claim file in the runner directory.
async function status(files, command = 'status', { liveTick = false } = {}) {
  const before = await snapshot(files, liveTick);
  try {
    const { stdout, stderr } = await exec(process.execPath, [cli.pathname, command], {
      env: { ...process.env, HOME: files.home, GR8R_TOKEN: '', GR8R_RUNNER_GITHUB_TOKEN: secret },
    });
    assert.equal(stderr, '');
    return stdout;
  } finally {
    assert.deepEqual(await snapshot(files, liveTick), before);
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
  t.mock.method(Date, 'now', () => 100_000);
  const claim = await claimFixture(files);
  await writeFile(files.claims, JSON.stringify({ t1: claim, t2: handoffClaim }));
  await writeFile(files.log, 'fixture output');
  assert.match(await status(files), /^Status: active/m);
  const output = await runnerStatus(files.dir, files.claims);
  assert.match(output, /Status: active/);
  assert.match(output, /Task: GR-1/);
  assert.match(output, /Run ID: run-1/);
  assert.match(output, /Stage: implementing/);
  assert.match(output, /^Elapsed: 90s$/m);
  assert.doesNotMatch(output, /^Commit:/m);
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

// Install the watch before checking the file so an early write cannot be missed. Bun can drop later change events
// for a file that is still being written, so a poll with no deadline backs the watch up; the test's timeout bounds it.
function watchTruncatedLog(log) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const check = () => {
    try {
      const content = readFileSync(log, 'utf8');
      if (content.endsWith('[Codex output truncated]\n')) resolve(content);
    } catch (error) {
      if (error.code !== 'ENOENT') reject(error);
    }
  };
  const watcher = watch(dirname(log), check);
  watcher.on('error', reject);
  const poll = setInterval(check, 10);
  check();
  return {
    truncated: promise,
    close: () => {
      clearInterval(poll);
      watcher.close();
    },
  };
}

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
${waitForRelease}
process.stdin.resume();
process.stdout.write(Buffer.alloc(1024 * 1024, 'x'), () => {
  whenReleased(${JSON.stringify(release)}, () => {
    process.stdout.write('after truncation', () => { process.exitCode = 3; });
  });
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
  const logWatch = watchTruncatedLog(files.log);
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const saves = [];
  const tick = runClaimTick(files.claims, {
    tasks: [task],
    stages: {
      implementing: {
        start: (_claim, checkpoint) =>
          runCodex({
            worktree,
            codexBin: worker,
            brief: 'fixture',
            async checkpoint(patch) {
              await checkpoint(patch);
              if (patch.activityAt !== undefined) saves.push(patch.activityAt);
            },
          }),
      },
    },
    notify: notice => notices.push(notice),
  });
  const outcome = tick.catch(error => error);
  let firstLog;
  try {
    firstLog = await Promise.race([
      logWatch.truncated,
      outcome.then(result => {
        throw new Error('Tick ended before truncating the log', { cause: result });
      }),
    ]);
    assert.match(firstLog, /\[Codex output truncated\]/);
    const output = await status(files, 'status', { liveTick: true });
    assert.ok(output.includes(`Log: ${files.log}`));
    assert.doesNotMatch(output, /Codex output truncated/);
  } finally {
    logWatch.close();
    clock++;
    await writeFile(release, '');
    await outcome;
  }
  const finished = await outcome;
  assert.equal(finished.phase, 'failed');
  assert.equal(notices.length, 1);
  assert.match(notices[0].snippet, /exited with 3/);
  assert.ok(notices[0].snippet.endsWith(files.log));
  assert.equal(saves.at(-1), clock, 'output after truncation produces a newer activity checkpoint');
  assert.equal((await readClaims(files.claims)).t1.activityAt, clock);
  assert.equal(await readFile(files.log, 'utf8'), firstLog);
});

test('worker output inside the activity interval is coalesced and saved on exit', { timeout: 10_000 }, async t => {
  const files = await fixture(t);
  const { worktree } = files;
  const worker = join(files.dir, 'systemd-run');
  const nextOutput = join(files.dir, 'next-output');
  const exit = join(files.dir, 'exit-worker');
  await mkdir(worktree, { recursive: true });
  await writeFile(
    worker,
    `#!${process.execPath}
${waitForRelease}
process.stdin.resume();
process.stdout.write('first chunk');
whenReleased(${JSON.stringify(nextOutput)}, () => {
  process.stdout.write('last chunk', () => {
    whenReleased(${JSON.stringify(exit)}, () => { process.exitCode = 3; });
  });
});
`,
    { mode: 0o700 },
  );
  const originalPath = process.env.PATH;
  process.env.PATH = `${files.dir}:${originalPath}`;
  t.after(() => {
    process.env.PATH = originalPath;
  });
  const start = Date.now();
  let clock = start;
  t.mock.method(Date, 'now', () => clock);
  const interval = 60_000;
  let deferred = false;
  // Hold the worker open until runCodex defers the checkpoint for its last chunk.
  const setTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms === interval) {
      deferred = true;
      writeFileSync(exit, '');
    }
    return setTimer(callback, ms, ...args);
  });
  const saves = [];
  const checkpoint = ({ activityAt }) => {
    if (activityAt === undefined) return;
    saves.push(activityAt);
    if (saves.length === 1) {
      clock++;
      writeFileSync(nextOutput, '');
    } else if (!deferred) writeFileSync(exit, '');
  };
  await assert.rejects(runCodex({ worktree, codexBin: worker, brief: 'fixture', checkpoint, activityIntervalMs: interval }), /exited with 3/);
  assert.ok(deferred, 'the second chunk is deferred until the interval elapses or the worker exits');
  assert.deepEqual(saves, [start, start + 1]);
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

const approvedCommit = 'a'.repeat(40);
const handoffClaim = {
  taskKey: 'GR-2',
  runId: 'run-2',
  phase: 'handoff',
  pending: null,
  startedAt: 100_000,
  activityAt: 130_000,
  pid: null,
  prepared: true,
  worktree: null,
  reviewRound: 0,
  implementation: { commit: approvedCommit },
  review: { verdict: 'approve', commit: approvedCommit, notes: 'Independent tests passed.' },
  context: {
    task: { subtasks: [], clarifications: [] },
    repository: { paths: ['README.md'], baseCommit: 'b'.repeat(40) },
    omitted: [],
  },
};

test('status preserves the current handoff and freezes its elapsed time', async t => {
  const { dir, claims } = await fixture(t);
  let clock = handoffClaim.activityAt;
  t.mock.method(Date, 'now', () => clock);
  const olderRun = { ...handoffClaim, phase: 'done', runId: 'run-3', activityAt: 120_000 };
  await writeFile(claims, JSON.stringify({ t1: olderRun, t2: handoffClaim }));

  const output = await runnerStatus(dir, claims);
  assert.match(output, /^Status: handoff$/m);
  assert.match(output, /^Task: GR-2$/m);
  assert.ok(output.includes(`Commit: ${approvedCommit}`));
  assert.match(output, /^Context: 0 subtasks, 0 owner comments, 1 tracked paths at /m);
  assert.match(output, /^Elapsed: 30s$/m);
  clock += 60_000;
  assert.equal(await runnerStatus(dir, claims), output);
  assert.deepEqual((await readClaims(claims)).t2, handoffClaim);
});

for (const phase of ['done', 'failed']) {
  test(`status reports idle when a newer ${phase} run supersedes the handoff`, async t => {
    const { dir, claims } = await fixture(t);
    t.mock.method(Date, 'now', () => 160_000);
    const newerRun = { ...handoffClaim, phase, runId: 'run-3', startedAt: 100_000, activityAt: 150_000 };
    await writeFile(claims, JSON.stringify({ t2: handoffClaim, t3: newerRun }));

    assert.equal(await runnerStatus(dir, claims), 'Status: idle');
  });
}
