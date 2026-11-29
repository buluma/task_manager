import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';

const bun = globalThis.Bun;
let hooks;
if (bun) {
  bun.plugin({
    name: 'test-icons',
    setup(build) {
      build.onResolve({ filter: /^virtual:icons$/ }, () => ({ path: 'icons', namespace: 'test' }));
      build.onLoad({ filter: /^icons$/, namespace: 'test' }, () => ({ exports: { ICONS: {} }, loader: 'object' }));
    },
  });
} else {
  hooks = nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'virtual:icons') return { url: 'data:text/javascript,export const ICONS = {}', shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
}

globalThis.document = { querySelectorAll: () => [] };
const { dOff } = await import('../core/utils.js');
const { groupTasks, matchF } = await import('./view-engine.js');
delete globalThis.document;
hooks?.deregister();

test('due-date groups place today, tomorrow and eight days out in separate groups', () => {
  const today = { due: dOff(0), status: 'todo' };
  const tomorrow = { due: dOff(1), status: 'todo' };
  const later = { due: dOff(8), status: 'todo' };
  const groups = groupTasks([today, tomorrow, later], 'due');

  assert.deepEqual(
    groups.map(({ name, tasks }) => ({ name, tasks, count: tasks.length })),
    [
      { name: 'Today', tasks: [today], count: 1 },
      { name: 'Next 7 days', tasks: [tomorrow], count: 1 },
      { name: 'Later', tasks: [later], count: 1 },
    ],
  );
});

test('the next seven days due filter includes today', () => {
  assert.equal(matchF({ due: dOff(0), status: 'todo' }, { f: 'due', op: 'is', v: ['week'] }), true);
});

test('due-date groups separate overdue open tasks from past-due closed tasks', () => {
  const open = { due: dOff(-1), status: 'todo' };
  const done = { due: dOff(-1), status: 'done' };
  const cancelled = { due: dOff(-1), status: 'cancelled' };
  assert.deepEqual(
    groupTasks([open, done, cancelled], 'due').map(({ key, tasks }) => [key, tasks]),
    [
      ['overdue', [open]],
      ['past', [done, cancelled]],
    ],
  );
});
