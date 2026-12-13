import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listeners, S } from './app-harness.js';
import { El } from './fake-dom.js';
import { seed } from '../src/data/seed.js';

const event = (target, { detail = 1, x = 0 } = {}) => ({ target, detail, button: 0, clientX: x, clientY: 0, preventDefault() {}, stopPropagation() {} });
const press = target => listeners.pointerdown.forEach(handler => handler(event(target)));
const release = (target, opts) => listeners.click.forEach(handler => handler(event(target, opts)));
/* A pointer click: the press and the click on the same element, unless `at` says where the click lands instead. */
function click(target, at = target) {
  press(target);
  release(at);
}
/* The drawer closes a task later, so a label's follow-up click on its control runs first. */
const settle = () => new Promise(resolve => setTimeout(resolve));

function openDrawer() {
  S.data = seed();
  Object.assign(S.ui, { pop: null, mention: null, modals: [], palette: null, cmtEdit: null, subOpen: null, composer: null, editCell: null });
  S.ui.drawer = S.data.tasks[0].id;
  return S.data.tasks;
}

test('an outside click closes an open picker first, and the next one closes the drawer', async () => {
  const [{ id }] = openDrawer();
  S.ui.pop = { type: 'status' };
  click(new El());
  assert.equal(S.ui.pop, null);
  await settle();
  assert.equal(S.ui.drawer, id);
  click(new El());
  await settle();
  assert.equal(S.ui.drawer, null);
});

test('drawer and picker clicks stay inside, task clicks switch directly, and other controls still run', async () => {
  const [first, second] = openDrawer();
  const child = new El();
  new El('drawer', {}, [child]);
  click(child);
  click(new El('pop', { popRoot: '' }));
  await settle();
  assert.equal(S.ui.drawer, first.id);
  const title = new El();
  new El('', { a: 'openTask', id: second.id }, [title]);
  click(title);
  await settle();
  assert.equal(S.ui.drawer, second.id);
  click(new El('', { a: 'selRow', id: first.id }));
  assert.ok(S.ui.sel.has(first.id));
  await settle();
  assert.equal(S.ui.drawer, null);
});

test('a suppressed click after dragging leaves the drawer open until a real background click', async () => {
  const [{ id }] = openDrawer();
  S.ui.suppressClick = true;
  click(new El());
  S.ui.suppressClick = false;
  await settle();
  assert.equal(S.ui.drawer, id);
  click(new El());
  await settle();
  assert.equal(S.ui.drawer, null);
});

test('a press that starts in the drawer keeps it open wherever the click lands', async () => {
  // Selecting text and releasing over the page, or a blur commit re-rendering the drawer under the pointer,
  // both send the click to an ancestor outside the drawer.
  const [{ id }] = openDrawer();
  const inside = new El();
  const page = new El('', {}, [new El('drawer', {}, [inside])]);
  click(inside, page);
  await settle();
  assert.equal(S.ui.drawer, id);
});

test('toast buttons leave the drawer alone, including Open on a task the toast names', async () => {
  const [first, second] = openDrawer();
  const dismiss = new El();
  new El('toast', {}, [dismiss]);
  click(dismiss);
  await settle();
  assert.equal(S.ui.drawer, first.id);
  // Open runs in the toast's own onclick, before the document's listener sees the click.
  S.ui.drawer = null;
  const open = new El();
  new El('toast', {}, [open]);
  press(open);
  S.ui.drawer = second.id;
  release(open);
  await settle();
  assert.equal(S.ui.drawer, second.id);
});

test("clicking a label's text runs its control before the drawer closes", async () => {
  openDrawer();
  S.ui.inboxUnread = false;
  const toggle = new El('', { a: 'toggleUnreadOnly' });
  const label = new El('', {}, [toggle]);
  click(label);
  release(toggle);
  assert.equal(S.ui.inboxUnread, true);
  await settle();
  assert.equal(S.ui.drawer, null);
});

test('an outside click leaves the drawer open while a comment edit or subtask is open', async () => {
  const [{ id }] = openDrawer();
  S.ui.cmtEdit = 'comment';
  click(new El());
  await settle();
  assert.equal(S.ui.drawer, id);
  assert.equal(S.ui.cmtEdit, 'comment');
  S.ui.cmtEdit = null;
  S.ui.subOpen = { tid: id, sid: 's1' };
  click(new El());
  await settle();
  assert.equal(S.ui.drawer, id);
  S.ui.subOpen = null;
});

test('navigating keeps the drawer, as go() does on desktop, whichever control navigates', async () => {
  const [{ id, project }] = openDrawer();
  click(new El('', { a: 'go', r: 'my' }));
  click(new El('', { a: 'openProject', id: project }));
  await settle();
  assert.equal(S.ui.route, 'project');
  assert.equal(S.ui.drawer, id);
});

test('keyboard clicks never dismiss the drawer, even after a press that made no click', async () => {
  const [{ id }] = openDrawer();
  release(new El(), { detail: 0 });
  // A right-click, a native card drag or a touch scroll presses without a click.
  press(new El());
  release(new El(), { detail: 0 });
  await settle();
  assert.equal(S.ui.drawer, id);
});

test('a drag outside the drawer, such as a column resize, is not a click that dismisses it', async () => {
  const [{ id }] = openDrawer();
  const header = new El();
  press(header);
  release(header, { x: 40 });
  await settle();
  assert.equal(S.ui.drawer, id);
});

test('a control that opens a modal leaves the drawer behind it', async () => {
  const [{ id }] = openDrawer();
  click(new El('', { a: 'newTask' }));
  assert.equal(S.ui.modals.length, 1);
  await settle();
  assert.equal(S.ui.drawer, id);
});
