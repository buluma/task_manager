import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureContext } from './context.js';

const route = { projectId: 'p1', repo: 'owner/repo', config: { base: 'main', test: 'bun test verification.test.js' } };
const baseCommit = 'a'.repeat(40);
const inspect = paths => async () => ({ baseCommit, paths });

test('context prioritizes mentioned tracked paths, then entry points, and allows empty task context', async () => {
  const paths = ['README.md', 'package.json', 'src/example.js', 'src/extra.js', 'src/with space.js'];
  const context = await captureContext(
    '/runner',
    { desc: 'Update ./src/example.js and `src/with space.js`. Leave missing.js alone.' },
    route,
    {},
    inspect(paths),
  );
  assert.deepEqual(context.repository.paths, ['src/example.js', 'src/with space.js', 'README.md', 'package.json', 'src/extra.js']);
  const empty = await captureContext('/runner', {}, route, {}, inspect([]));
  assert.deepEqual(empty.task, { key: '', title: '', description: '', subtasks: [], clarifications: [] });
  assert.deepEqual(empty.repository, { base: 'main', baseCommit, test: route.config.test, toolchain: null, paths: [] });
  assert.deepEqual(empty.omitted, []);
});

test('context bounds fields and source counts and reports omitted sources', async () => {
  const members = [{ id: 'm1', role: 'Owner' }];
  const comments = Array.from({ length: 13 }, (_, i) => ({ id: `c${i}`, task: 't1', by: 'm1', text: 'Runner context: ' + 'x'.repeat(1200) }));
  const task = { id: 't1', subtasks: Array.from({ length: 25 }, () => ({ title: 'x'.repeat(300) })) };
  const paths = Array.from({ length: 50 }, (_, i) => `src/${i}.js`);
  const context = await captureContext('/runner', task, route, { members, comments }, inspect(paths));
  assert.equal(context.task.subtasks.length, 24);
  assert.equal(context.task.subtasks[0].title.length, 240);
  assert.equal(context.task.clarifications.length, 12);
  assert.equal(context.task.clarifications[0].text.length, 1000);
  assert.equal(context.repository.paths.length, 48);
  assert.deepEqual(context.omitted, ['subtasks', 'subtask titles', 'owner comments', 'owner comment text', 'tracked paths']);
});
