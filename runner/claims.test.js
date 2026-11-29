import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { queueTasks } from './eligibility.js';
import { createReviewStages } from './review.js';
import { readClaims, runClaimStages, runClaimTick, withClaimLock, writeClaims } from './claims.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gr8r-claims-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'claims.json');
}

const task = { id: 't1', key: 'GR-1' };
const phases = ['claimed', 'briefed', 'implementing', 'reviewing', 'approved', 'published', 'done'];

test('claim is private and durable before workspace writes, and only one task is prepared', async t => {
  const file = await fixture(t);
  const calls = [];
  const prepare = async (currentTask, claim) => {
    assert.deepEqual((await readClaims(file))[currentTask.id], claim);
    calls.push(currentTask.id);
  };
  const tasks = [task, { id: 't2', key: 'GR-2' }];
  const tick = () => runClaimTick(file, { tasks, queue: async () => tasks, prepare });
  await tick();
  await tick();
  const claims = await readClaims(file);
  assert.deepEqual(Object.keys(claims), ['t1']);
  assert.deepEqual(calls, ['t1']);
  assert.equal(claims.t1.phase, 'claimed');
  assert.equal(claims.t1.prepared, true);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test('interrupted workspace preparation retries against the stable task ID and latest key', async t => {
  const file = await fixture(t);
  const run = (currentTask, prepare) => runClaimTick(file, { tasks: [currentTask], queue: async () => [currentTask], prepare });
  await assert.rejects(
    run(task, () => {
      throw new Error('lost response');
    }),
    /lost response/,
  );
  const { runId } = (await readClaims(file)).t1;
  await run({ ...task, key: 'OPS-9' }, (moved, claim) => {
    assert.equal(moved.key, 'OPS-9');
    assert.equal(claim.runId, runId);
  });
  assert.equal((await readClaims(file)).t1.prepared, true);
});

const flockMissing = spawnSync('flock', ['--version']).error?.code === 'ENOENT';
test('a concurrent tick cannot acquire the claims lock', { skip: flockMissing && 'requires util-linux flock, which is not bundled with macOS' }, async t => {
  const file = await fixture(t);
  await withClaimLock(file, async () => {
    assert.equal(await withClaimLock(file, () => assert.fail('lock acquired twice')), undefined);
  });
  assert.equal(await withClaimLock(file, () => true), true);
});

test('a corrupt claim file is preserved and stops pickup', async t => {
  const file = await fixture(t);
  await writeFile(file, '{');
  await assert.rejects(runClaimTick(file, { queue: () => assert.fail('queued after corruption') }), SyntaxError);
  assert.equal(await readFile(file, 'utf8'), '{');
});

for (let i = 1; i < phases.length; i++) {
  const from = phases[i - 1];
  const to = phases[i];
  test(`a killed worker at ${from} → ${to} is recovered without a second launch`, async t => {
    const file = await fixture(t);
    const claim = { runId: 'run-1', phase: from, pid: null, worktree: null, startedAt: 1, reviewRound: 0, prepared: true, pending: null };
    await writeClaims(file, { t1: claim });
    const worker = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    await once(worker, 'spawn');
    t.after(() => worker.kill());
    const stages = {
      [to]: {
        async start(_claim, checkpoint) {
          assert.equal((await readClaims(file)).t1.pending, to);
          await checkpoint({ pid: worker.pid });
        },
        recover() {
          return { worktree: '/worktree' };
        },
      },
    };
    // Exercise real /proc worker identity on Linux. Elsewhere the child exit event supplies liveness for the phase tests.
    const identifyWorker = process.platform === 'linux' ? undefined : () => (worker.signalCode === null ? 'test-worker' : null);
    const tick = () => runClaimTick(file, { tasks: [task], stages, identifyWorker });
    await tick();
    stages[to].start = () => assert.fail('launched twice');
    stages[to].recover = () => assert.fail('recovered while worker was alive');
    await tick();
    const exited = once(worker, 'exit');
    worker.kill('SIGKILL');
    await exited;
    stages[to].recover = () => ({ worktree: '/worktree' });
    await tick();
    const { activityAt, ...settled } = (await readClaims(file)).t1;
    assert.ok(Number.isSafeInteger(activityAt) && activityAt > claim.startedAt);
    assert.deepEqual(settled, { ...claim, taskKey: task.key, phase: to, worktree: '/worktree', workerIdentity: null });
  });
}

test('an armed launch with no saved PID or recovery evidence fails once and leaves the task alone', async t => {
  const file = await fixture(t);
  const claim = { runId: 'run-1', phase: 'briefed', pid: null, worktree: null, startedAt: 1, reviewRound: 0, prepared: true, pending: 'implementing' };
  await writeClaims(file, { t1: claim });
  const notices = [];
  const tick = () =>
    runClaimTick(file, {
      tasks: [task],
      queue: async () => [],
      stages: { implementing: { start: () => assert.fail('relaunched ambiguous stage') } },
      notify: notice => notices.push(notice),
    });
  await tick();
  await tick();
  assert.equal((await readClaims(file)).t1.phase, 'failed');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].type, 'needs');
  assert.match(notices[0].snippet, /implementing/);
});

for (const phase of ['failed', 'done']) {
  test(`a ${phase} claim can be picked up when the task is returned to Todo and marked ready`, async t => {
    const file = await fixture(t);
    const current = { ...task, status: phase === 'done' ? 'done' : 'progress', labels: ['agent-ready'], project: 'p1' };
    const data = { tasks: [current], projects: [{ id: 'p1', key: 'GR', agentPickup: true, repo: 'owner/repo' }] };
    const config = { GR: { repo: 'owner/repo' } };
    const prepare = (_task, claim) => {
      assert.notEqual(claim.runId, 'first-run');
    };
    const queue = () => queueTasks(data, config, () => assert.fail('unexpected escalation'));
    const tick = () => runClaimTick(file, { tasks: data.tasks, queue, prepare });
    await writeClaims(file, {
      [task.id]: { phase, runId: 'first-run', pid: null, worktree: null, startedAt: 1, reviewRound: 0, prepared: true, pending: null },
    });
    assert.equal(await tick(), null);
    current.status = 'todo';
    current.labels = [];
    assert.equal(await tick(), null);
    current.labels = ['agent-ready'];
    assert.equal((await tick()).phase, 'claimed');
    assert.notEqual((await readClaims(file))[task.id].runId, 'first-run');
  });
}

test('a reused PID does not block recovery of a pending stage', async t => {
  const file = await fixture(t);
  await writeClaims(file, {
    [task.id]: {
      phase: 'briefed',
      pending: 'implementing',
      runId: 'old-run',
      pid: process.pid,
      workerIdentity: 'old-worker',
      worktree: null,
      startedAt: 1,
      reviewRound: 0,
      prepared: true,
    },
  });
  const result = await runClaimTick(file, {
    tasks: [task],
    identifyWorker: () => 'new-worker',
    stages: { implementing: { recover: () => ({ worktree: '/saved' }) } },
  });
  assert.equal(result.phase, 'implementing');
  assert.equal(result.pid, null);
  assert.equal(result.workerIdentity, null);
});

// Stages that each finish at once, recording the order they ran in. Overrides replace a stage.
function quickStages(calls, overrides = {}) {
  const stage = (name, extra = {}) => ({ ...extra, start: async () => (calls.push(name), {}) });
  return {
    briefed: stage('brief', { retryLimit: 3 }),
    implementing: stage('implement'),
    reviewing: stage('review', { retryLimit: 3 }),
    approved: stage('approve'),
    published: stage('publish', { retryLimit: 3 }),
    done: stage('clean up', { retryLimit: 3 }),
    ...overrides,
  };
}

test('one tick runs a claim through every stage, re-reading the workspace before each stage', async t => {
  const file = await fixture(t);
  const calls = [];
  let reads = 0;
  const stages = quickStages(calls);
  const input = async () => (reads++, { tasks: [task], queue: async () => [task, { id: 't2', key: 'GR-2' }], prepare: async () => {}, stages });
  const claim = await runClaimStages(file, input);
  assert.equal(claim.phase, 'done');
  assert.deepEqual(calls, ['brief', 'implement', 'review', 'approve', 'publish', 'clean up']);
  assert.equal(reads, 6);
  // The next ready task waits for the next tick instead of starting in this one.
  assert.deepEqual(Object.keys(await readClaims(file)), ['t1']);
});

test('a review that asks for changes goes straight back to implementation in the same tick', async t => {
  const file = await fixture(t);
  const calls = [];
  let reviews = 0;
  const stages = quickStages(calls, {
    reviewing: { retryLimit: 3, start: async () => (calls.push('review'), reviews++ ? {} : { retry: true, review: { notes: 'fix it' } }) },
  });
  const claim = await runClaimStages(file, async () => ({ tasks: [task], queue: async () => [task], prepare: async () => {}, stages }));
  assert.equal(claim.phase, 'done');
  assert.equal(claim.reviewRound, 1);
  assert.deepEqual(calls, ['brief', 'implement', 'review', 'implement', 'review', 'approve', 'publish', 'clean up']);
});

test('a failed attempt ends the tick so its retries wait for later ticks', async t => {
  const file = await fixture(t);
  const calls = [];
  const stages = quickStages(calls, {
    reviewing: {
      retryLimit: 3,
      start: async () => {
        calls.push('review');
        throw new Error('CLIProxyAPI returned HTTP 503');
      },
    },
  });
  const input = async () => ({ tasks: [task], queue: async () => [task], prepare: async () => {}, stages });
  const claim = await runClaimStages(file, input);
  assert.equal(claim.phase, 'implementing');
  assert.equal(claim.retryState.attempts, 1);
  assert.deepEqual(calls, ['brief', 'implement', 'review']);
  assert.equal((await runClaimStages(file, input)).retryState.attempts, 2);
});

test('a stage that is not configured ends the tick instead of looping', async t => {
  const file = await fixture(t);
  const calls = [];
  const stages = quickStages(calls);
  delete stages.reviewing;
  const claim = await runClaimStages(file, async () => ({ tasks: [task], queue: async () => [task], prepare: async () => {}, stages }));
  assert.equal(claim.phase, 'implementing');
  assert.deepEqual(calls, ['brief', 'implement']);
});

test('a tick stops starting stages once its time budget is spent', async t => {
  const file = await fixture(t);
  const calls = [];
  let clock = 0;
  const stages = quickStages(calls, {
    implementing: { start: async () => (calls.push('implement'), (clock += 31 * 60_000), {}) },
  });
  const input = async () => ({ tasks: [task], queue: async () => [task], prepare: async () => {}, stages });
  const claim = await runClaimStages(file, input, { budgetMs: 30 * 60_000, now: () => clock });
  assert.equal(claim.phase, 'implementing');
  assert.deepEqual(calls, ['brief', 'implement']);
  assert.equal((await runClaimStages(file, input, { now: () => clock })).phase, 'done');
});

test('with nothing to pick up, a chained tick returns at once', async t => {
  const file = await fixture(t);
  assert.equal(await runClaimStages(file, async () => ({ tasks: [], queue: async () => [], prepare: async () => {} })), null);
});

test('review-only approval hands off the commit and releases the slot on the next tick', { skip: flockMissing }, async t => {
  const file = await fixture(t);
  const first = { ...task, status: 'progress', title: 'A' };
  const second = { id: 't2', key: 'GR-2', status: 'todo', title: 'B' };
  const route = { projectId: 'p1', repo: 'buluma/task_manager', config: {} };
  const commit = 'a'.repeat(40);
  const worktree = join(dirname(file), 'worktrees', 'run-1-0');
  const review = { verdict: 'approve', notes: 'LGTM' };
  const tests = { passed: true, output: 'ok' };
  await writeClaims(file, {
    t1: {
      runId: 'run-1',
      phase: 'implementing',
      pending: null,
      pid: null,
      worktree,
      startedAt: 1,
      prepared: true,
      reviewRound: 0,
      routing: { projectId: route.projectId, repo: route.repo },
      originalBase: 'b'.repeat(40),
      implementation: { commit, worktree, report: 'report' },
    },
  });

  const stages = createReviewStages({
    dir: dirname(file),
    routeFor: () => route,
    claude: { review: async () => review },
    collect: async () => ({ commit, tests, diff: 'diff' }),
  });
  assert.equal(stages.published, undefined);

  const notices = [];
  let queued = 0;
  const tick = (tickStages = stages) =>
    withClaimLock(file, () =>
      runClaimStages(file, async () => ({
        tasks: [first, second],
        queue: async () => {
          queued++;
          return [second];
        },
        prepare: async () => {},
        stages: tickStages,
        notify: async notice => notices.push(notice),
        notifyReview: () => assert.fail('handoff must come from Runner'),
      })),
    );

  assert.equal((await tick()).phase, 'handoff');
  assert.equal(queued, 0);
  const { t1: handedOff } = await readClaims(file);
  assert.equal(handedOff.implementation.commit, commit);
  assert.deepEqual(handedOff.review, { ...review, commit, tests });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].type, 'needs');
  assert.equal(notices[0].task, first.key);
  assert.equal(notices[0].dedupeKey, handedOff.runId);
  assert.ok(notices[0].snippet.includes(commit));
  assert.ok(notices[0].snippet.includes('claims.json'));
  assert.ok(notices[0].snippet.includes(worktree));

  assert.equal((await tick({})).taskKey, second.key);
  first.status = 'done';
  await tick({});
  first.status = 'cancelled';
  await tick({});
  assert.equal(queued, 1);
  assert.equal(notices.length, 1);
  const claims = await readClaims(file);
  assert.deepEqual(claims.t1, handedOff);
  assert.equal(claims.t2.taskKey, second.key);
});
