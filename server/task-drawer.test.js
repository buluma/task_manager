import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listeners, S } from './app-harness.js';
import { El } from './fake-dom.js';
import { seed } from '../src/data/seed.js';

function click(target) {
  for (const handler of listeners.click) handler({ target, detail: 1, preventDefault() {}, stopPropagation() {} });
}

test('an outside click dismisses the task drawer and any open picker together', () => {
  S.data = seed();
  S.ui.drawer = S.data.tasks[0].id;
  S.ui.pop = { type: 'status' };
  S.ui.cmtEdit = 'comment';
  click(new El());
  assert.equal(S.ui.drawer, null);
  assert.equal(S.ui.pop, null);
  assert.equal(S.ui.cmtEdit, null);
});

test('drawer and picker clicks stay inside, task clicks switch directly, and other controls still run', () => {
  S.data = seed();
  const [first, second] = S.data.tasks;
  S.ui.drawer = first.id;
  const child = new El();
  new El('drawer', {}, [child]);
  click(child);
  click(new El('pop', { popRoot: '' }));
  assert.equal(S.ui.drawer, first.id);
  const title = new El();
  new El('', { a: 'openTask', id: second.id }, [title]);
  click(title);
  assert.equal(S.ui.drawer, second.id);
  click(new El('', { a: 'selRow', id: first.id }));
  assert.ok(S.ui.sel.has(first.id));
  assert.equal(S.ui.drawer, null);
});

test('a suppressed click after dragging leaves the drawer open until a real background click', () => {
  S.data = seed();
  const { id } = S.data.tasks[0];
  S.ui.drawer = id;
  S.ui.suppressClick = true;
  click(new El());
  S.ui.suppressClick = false;
  assert.equal(S.ui.drawer, id);
  click(new El());
  assert.equal(S.ui.drawer, null);
});
