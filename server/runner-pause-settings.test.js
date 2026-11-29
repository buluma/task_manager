import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, S, emptyWorkspace } from './app-harness.js';
import { reportRunnerState } from '../src/core/runner.js';

const { settingsBody } = await import('../src/pages/settings.js');

const panel = () => settingsBody('permissions', 'Access & automations');
const status = () => panel().match(/(Running|Pausing|Paused|Resuming)<\/span>/)?.[1];
const button = () => panel().match(/data-a="runnerPause" data-v="(pause|resume)"( disabled)?/);

function setup() {
  S.data = emptyWorkspace();
  S.ui.runnerSave = null;
}

test('the runner shows Running with a Pause button when it has never been paused', () => {
  setup();
  assert.equal(status(), 'Running');
  assert.equal(button()[1], 'pause');
});

test('pausing shows Saving until the save is confirmed, then Pausing until the runner reports Paused', () => {
  setup();
  app.A.runnerPause({ dataset: { v: 'pause' } });
  assert.equal(S.data.runner.paused, true);
  assert.equal(S.data.runner.pausedBy, S.data.me);
  assert.match(panel(), /Saving…/);
  assert.equal(button()[2], ' disabled');

  app.runnerPauseSaved();
  assert.doesNotMatch(panel(), /Saving…/);
  assert.equal(status(), 'Pausing');
  assert.equal(button()[1], 'resume');

  reportRunnerState(S.data, 'paused', Date.now());
  assert.equal(status(), 'Paused');

  app.A.runnerPause({ dataset: { v: 'resume' } });
  app.runnerPauseSaved();
  assert.equal(status(), 'Resuming');
  reportRunnerState(S.data, 'running', Date.now());
  assert.equal(status(), 'Running');
});

test('a rejected save puts back the last confirmed setting and shows the error', () => {
  setup();
  app.A.runnerPause({ dataset: { v: 'pause' } });
  app.runnerPauseRejected('data.runner.paused: expected true or false');
  assert.equal(S.data.runner, undefined);
  assert.equal(status(), 'Running');
  assert.match(panel(), /role="alert">.*Not saved: data\.runner\.paused: expected true or false/s);

  setup();
  app.A.runnerPause({ dataset: { v: 'pause' } });
  app.runnerPauseSaved();
  reportRunnerState(S.data, 'paused', 5);
  const confirmed = structuredClone(S.data.runner);
  app.A.runnerPause({ dataset: { v: 'resume' } });
  app.runnerPauseRejected('HTTP 413');
  assert.deepEqual(S.data.runner, confirmed);
  assert.equal(status(), 'Paused');
});

test('a save or rejection unrelated to the pause leaves the panel alone', () => {
  setup();
  app.runnerPauseSaved();
  app.runnerPauseRejected('other save');
  assert.equal(S.ui.runnerSave, null);
  assert.equal(S.data.runner, undefined);
  assert.doesNotMatch(panel(), /Not saved/);
});
