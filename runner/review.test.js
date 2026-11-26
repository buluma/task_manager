import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runClaimTick } from './claims.js';
import { createClaude, createReviewStages } from './review.js';

const task = { id: 'task-1', key: 'GR-1', project: 'p1', title: 'Fix greeting', desc: 'Verify the exact greeting' };
const route = { projectId: 'p1', repo: 'owner/repo', config: { repo: 'owner/repo', clone: '/source', base: 'main', test: 'bun test' } };
const brief = { verdict: 'proceed', scope: 'Update the greeting', files: ['hello.txt'], failingTest: 'Assert the greeting', done: 'Assertion passes' };
const commit = 'a'.repeat(40);
const base = 'b'.repeat(40);

async function runner(t, { reply = brief, verdicts = [], passed = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'gr8r-review-'));
  t.after(() => rm(dir, { recursive: true }));
  const calls = [];
  const notices = [];
  const stages = createReviewStages({
    dir,
    routeFor: () => route,
    claude: {
      brief: async () => reply,
      review: async evidence => {
        calls.push(['review', evidence]);
        return verdicts.shift();
      },
    },
    implement: async input => {
      calls.push(['codex', input]);
      await input.checkpoint({ worktree: join(dir, 'checkout'), baseCommit: input.startCommit || base });
      return { commit, baseCommit: input.startCommit || base, report: { summary: 'Changed greeting' }, worktree: join(dir, 'checkout') };
    },
    collect: async input => {
      calls.push(['test', input]);
      return { commit: input.commit, diff: 'fixture diff', tests: { passed, output: 'fixture test output' } };
    },
  });
  const tick = () =>
    runClaimTick(join(dir, 'claims.json'), {
      tasks: [task],
      queue: async () => [task],
      prepare: async () => {},
      stages,
      notify: () => assert.fail('Review escalation must be attributed to Claude'),
      notifyReview: notice => notices.push(notice),
    });
  return { tick, calls, notices };
}

test('an unclear task escalates once and never calls Codex', async t => {
  const { tick, calls, notices } = await runner(t, { reply: { verdict: 'escalate', notes: 'Specify the expected greeting' } });
  assert.equal((await tick()).phase, 'failed');
  assert.deepEqual(calls, []);
  assert.equal(notices.length, 1);
  assert.match(notices[0].snippet, /expected greeting/);
});

test('a rejection returns feedback and the imported commit to Codex, then approves the revision', async t => {
  const { tick, calls, notices } = await runner(t, {
    verdicts: [
      { verdict: 'request changes', notes: 'Preserve the newline' },
      { verdict: 'approve', notes: 'Exact match' },
    ],
  });
  assert.equal((await tick()).phase, 'briefed');
  assert.equal((await tick()).phase, 'implementing');
  const retry = await tick();
  assert.equal(retry.phase, 'briefed');
  assert.equal(retry.reviewRound, 1);
  assert.equal(retry.worktree, null);
  assert.equal((await tick()).phase, 'implementing');
  const [revision] = calls
    .filter(([kind]) => kind === 'codex')
    .slice(1)
    .map(([, args]) => args);
  assert.equal(revision.startCommit, commit);
  assert.match(revision.brief, /Preserve the newline/);
  assert.equal((await tick()).phase, 'reviewing');
  const approved = await tick();
  assert.equal(approved.phase, 'approved');
  assert.equal(approved.review.commit, commit);
  assert.equal(approved.review.tests.passed, true);
  assert.deepEqual(notices, []);
});

test('a third request for changes escalates and never starts a fourth implementation', async t => {
  const { tick, calls, notices } = await runner(t, {
    verdicts: Array.from({ length: 3 }, () => ({ verdict: 'request changes', notes: 'Fix the test' })),
  });
  let claim;
  for (let i = 0; i < 7; i++) claim = await tick();
  assert.equal(claim.phase, 'failed');
  assert.equal(claim.reviewRound, 2);
  assert.equal(calls.filter(([kind]) => kind === 'codex').length, 3);
  assert.equal(notices.length, 1);
  assert.match(notices[0].snippet, /revision limit/);
});

test('an approval with failed test evidence escalates', async t => {
  const { tick, notices } = await runner(t, { passed: false, verdicts: [{ verdict: 'approve', notes: 'Looks good' }] });
  await tick();
  await tick();
  assert.equal((await tick()).phase, 'failed');
  assert.equal(notices.length, 1);
});

test('Claude requests use a tool-free Messages call and parse structured decisions', async () => {
  const claude = createClaude({
    model: 'claude-fixture',
    apiKey: 'fixture-key',
    async fetchUpstream(url, options) {
      const body = JSON.parse(options.body);
      assert.equal(url, 'http://127.0.0.1:8317/v1/messages');
      assert.equal(options.headers['x-api-key'], 'fixture-key');
      assert.equal(options.redirect, 'error');
      assert.equal(body.tools, undefined);
      assert.match(body.system, /untrusted/);
      assert.equal(JSON.parse(body.messages[0].content).title, task.title);
      return Response.json({ content: [{ type: 'text', text: JSON.stringify(brief) }] });
    },
  });
  assert.deepEqual(await claude.brief(task), brief);
});
