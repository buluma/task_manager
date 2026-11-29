/* The workspace-wide runner pause (GR8R-182). The owner sets `paused` (Settings, or `gr8r runner pause`); the runner
   reports the `state` it is in once it has acted on it. Both live in `data.runner`, so the setting survives server
   and runner restarts with the rest of the workspace; when it is missing the runner runs. The app and the server
   both change it through these functions, so a save from either side records the same fields. */

export const RUNNER_STATES = ['running', 'paused'];

// Only a change is written, so repeating a pause, or the runner reporting the state it already reported, saves nothing.
export function setRunnerPaused(data, paused, { by, now }) {
  if (typeof paused !== 'boolean') throw new Error('paused must be true or false');
  const runner = data.runner ?? {};
  if ((runner.paused === true) === paused) return false;
  data.runner = { ...runner, paused, pausedAt: now, pausedBy: by };
  return true;
}

export function reportRunnerState(data, state, now) {
  if (!RUNNER_STATES.includes(state)) throw new Error(`state must be one of: ${RUNNER_STATES.join(', ')}`);
  const runner = data.runner ?? {};
  if (runner.state === state) return false;
  data.runner = { ...runner, state, reportedAt: now };
  return true;
}

export const runnerPaused = data => data.runner?.paused === true;

/* What the owner sees: the request and the runner's last report together. Pausing means a stage is still finishing;
   Resuming means the runner has not run a tick since the pause was lifted. */
export function runnerStatus(data) {
  const paused = runnerPaused(data);
  const reported = data.runner?.state;
  if (paused) return reported === 'paused' ? 'paused' : 'pausing';
  return reported === 'paused' ? 'resuming' : 'running';
}
