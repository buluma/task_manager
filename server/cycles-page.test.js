import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, emptyWorkspace, S } from './app-harness.js';

const { currentCycle } = await import('../src/core/store.js');
const { pageCycles } = await import('../src/pages/cycles.js');

const weeksBefore = (cycle, n) => new Date(Date.parse(cycle + 'T00:00:00Z') - n * 7 * 864e5).toISOString().slice(0, 10);
const rows = html => [...html.matchAll(/data-a="openCycleBreakdown" data-id="([^"]+)"/g)].map(m => m[1]);

test('Previous cycles shows eight at first and reveals older ones, including cycles known only from moved work', () => {
  S.data = emptyWorkspace();
  S.views = {};
  S.ui.workspace = 'all';
  S.ui.pastCycles = undefined;
  const project = S.data.projects[0].id;
  const cur = currentCycle();
  const past = Array.from({ length: 11 }, (_, i) => weeksBefore(cur, i + 1));
  // Ten cycles from live tasks; the oldest only from the server's counts of moved tasks.
  past.slice(0, 10).forEach((cycle, i) => S.data.tasks.push({ id: 't' + i, key: 'T-' + i, title: 'Done ' + i, project, status: 'done', cycle }));
  S.data.closedTotals = { [project]: { done: 1, cancelled: 0, members: {}, cycles: { [past[10]]: { total: 1, done: 1, carried: 0 } } } };

  let html = pageCycles();
  assert.deepEqual(rows(html), past.slice(0, 8));
  assert.match(html, /data-a="morePastCycles"[^>]*>[^<]*3 of 3 older/);

  app.A.morePastCycles({ dataset: {} });
  html = pageCycles();
  assert.deepEqual(rows(html), past);
  assert.doesNotMatch(html, /morePastCycles/);
});
