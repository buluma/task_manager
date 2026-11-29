import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseRoutes, readRoutes, selectModels, validModels } from './routing.js';

const routes = {
  routine: { review: 'claude-sonnet-5-5', implementation: 'gpt-6.1-terra' },
  complex: { review: 'claude-opus-5-5', implementation: 'gpt-6.2-sol' },
};
const fallback = { review: 'claude-opus-5-5', implementation: 'gpt-6.2-sol' };

test('the committed mapping is valid', async () => {
  const committed = await readRoutes();
  assert.deepEqual(Object.keys(committed).sort(), ['complex', 'routine']);
});

test('the mapping needs both routes with a Claude review model and an implementation model', () => {
  assert.deepEqual(parseRoutes(routes), routes);
  for (const value of [
    null,
    [],
    { routine: routes.routine },
    { ...routes, urgent: routes.complex },
    { ...routes, routine: { review: 'gpt-6.2-sol', implementation: 'gpt-6.1-terra' } },
    { ...routes, routine: { review: 'claude-sonnet-5-5' } },
    { ...routes, complex: { review: 'claude-opus-5-5', implementation: 'gpt 6.2; rm -rf /' } },
    { ...routes, complex: { review: 'claude-opus-5-5', implementation: 'gpt-6.2-sol', extra: 'claude-haiku-5-5' } },
  ])
    assert.throws(() => parseRoutes(value), /Invalid model routes/, JSON.stringify(value));
});

test('readRoutes rejects a file that is not JSON', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gr8r-routes-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = join(dir, 'routes.json');
  await writeFile(file, '{');
  await assert.rejects(readRoutes(file), /Invalid model routes/);
  await writeFile(file, JSON.stringify(routes));
  assert.deepEqual(await readRoutes(file), routes);
});

test('routing on uses the mapped models for the route', () => {
  assert.deepEqual(selectModels({ mode: 'on', route: 'routine', reason: 'One file', routes, fallback }), {
    mode: 'on',
    route: 'routine',
    reason: 'One file',
    ...routes.routine,
  });
  assert.equal(selectModels({ mode: 'on', route: 'complex', reason: 'Persistence', routes, fallback }).implementation, 'gpt-6.2-sol');
});

test('shadow routing keeps the configured pair and records the proposal', () => {
  assert.deepEqual(selectModels({ mode: 'shadow', route: 'routine', reason: 'One file', routes, fallback }), {
    mode: 'shadow',
    route: 'routine',
    reason: 'One file',
    ...fallback,
    proposed: routes.routine,
  });
});

test('routing off keeps the configured pair, with or without a route', () => {
  assert.deepEqual(selectModels({ mode: 'off', routes, fallback }), { mode: 'off', ...fallback });
  assert.deepEqual(selectModels({ mode: 'off', route: 'complex', reason: 'Two modules', routes, fallback }), {
    mode: 'off',
    route: 'complex',
    reason: 'Two modules',
    ...fallback,
  });
});

test('a saved selection is checked before reuse', () => {
  assert.ok(validModels(selectModels({ mode: 'shadow', route: 'routine', reason: 'One file', routes, fallback })));
  assert.ok(validModels({ mode: 'off', ...fallback }));
  assert.ok(!validModels({ mode: 'on', route: 'routine', reason: 'x', review: 'gpt-6.2-sol', implementation: 'gpt-6.2-sol' }));
  assert.ok(!validModels({ mode: 'sometimes', ...fallback }));
  assert.ok(!validModels({ mode: 'on', route: 'urgent', reason: 'x', ...fallback }));
  assert.ok(!validModels({ mode: 'on', ...fallback }));
});
