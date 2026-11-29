import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportRunnerState, runnerPaused, runnerStatus, setRunnerPaused } from './runner.js';

const ctx = { by: 'm1', now: 1000 };

test('a workspace with no runner setting runs', () => {
  assert.equal(runnerPaused({}), false);
  assert.equal(runnerStatus({}), 'running');
});

test('pausing and resuming record who and when, and only a change is written', () => {
  const data = {};
  assert.equal(setRunnerPaused(data, true, ctx), true);
  assert.deepEqual(data.runner, { paused: true, pausedAt: 1000, pausedBy: 'm1' });
  assert.equal(setRunnerPaused(data, true, { by: 'm2', now: 2000 }), false);
  assert.deepEqual(data.runner, { paused: true, pausedAt: 1000, pausedBy: 'm1' });
  assert.equal(setRunnerPaused(data, false, { by: 'agent-claude', now: 3000 }), true);
  assert.deepEqual(data.runner, { paused: false, pausedAt: 3000, pausedBy: 'agent-claude' });
  assert.equal(setRunnerPaused({}, false, ctx), false);
  assert.throws(() => setRunnerPaused({}, 'yes', ctx), /paused must be true or false/);
});

test('the runner report keeps the pause request and only a new state is written', () => {
  const data = {};
  setRunnerPaused(data, true, ctx);
  assert.equal(reportRunnerState(data, 'paused', 5000), true);
  assert.deepEqual(data.runner, { paused: true, pausedAt: 1000, pausedBy: 'm1', state: 'paused', reportedAt: 5000 });
  assert.equal(reportRunnerState(data, 'paused', 6000), false);
  assert.equal(data.runner.reportedAt, 5000);
  assert.throws(() => reportRunnerState(data, 'pausing', 7000), /state must be one of: running, paused/);
});

test('the status combines the request with what the runner last reported', () => {
  const data = {};
  setRunnerPaused(data, true, ctx);
  assert.equal(runnerStatus(data), 'pausing');
  reportRunnerState(data, 'paused', 2000);
  assert.equal(runnerStatus(data), 'paused');
  setRunnerPaused(data, false, ctx);
  assert.equal(runnerStatus(data), 'resuming');
  reportRunnerState(data, 'running', 3000);
  assert.equal(runnerStatus(data), 'running');
});
