import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { createServer } from 'vite';
import { normalizeState } from '../../server/state.js';

const originalDocument = globalThis.document;
const originalAddEventListener = globalThis.addEventListener;
// The actions render into the app and overlay containers when opening the dialog.
globalThis.document = {
  addEventListener() {},
  documentElement: { setAttribute() {}, removeAttribute() {} },
  querySelector: selector => (['#app', '#layer'].includes(selector) ? {} : null),
  querySelectorAll: () => [],
  getElementById: () => null,
};
globalThis.addEventListener = () => {};
const fetch = mock.method(globalThis, 'fetch', async () => {
  throw new Error('Offline workspace');
});
const vite = await createServer({
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, watch: null, ws: false },
});
after(async () => {
  await setTimeout(30); // Let the dialog's deferred autofocus finish before restoring the DOM.
  await vite.close();
  fetch.mock.restore();
  globalThis.document = originalDocument;
  globalThis.addEventListener = originalAddEventListener;
});

const { A, createProject, createTask } = await vite.ssrLoadModule('/src/actions/actions.js');
const { S } = await vite.ssrLoadModule('/src/core/store.js');
const { removeLevel, scaleOf } = await vite.ssrLoadModule('/src/core/priorities.js');
const { emptyWorkspace } = await vite.ssrLoadModule('/src/data/seed.js');
const { TEMPLATES } = await vite.ssrLoadModule('/src/overlays/modals.js');
const template = TEMPLATES.find(t => t.id === 'web');

for (const [label, removed, dialogPriority, firstTemplatePriority, otherTemplatePriority] of [
  ['Medium deleted', 'medium', 'none', 'high', 'none'],
  ['High deleted', 'high', 'medium', 'none', 'medium'],
  ['default scale', null, 'medium', 'high', 'medium'],
]) {
  test(`dialog and template task priorities with ${label}`, () => {
    const data = (S.data = emptyWorkspace());
    S.ui.modals = [];
    if (removed) removeLevel(data, removed, 'none', Date.now());

    A.newTask();
    const dialogTask = createTask({ ...S.ui.form, title: 'Dialog task' });
    const project = createProject({ name: 'Template project', lead: data.me, icon: 'folder', color: 'slate' }, template.id);
    const templateTasks = data.tasks.filter(t => t.project === project.id);

    assert.doesNotThrow(() => normalizeState({ data }));
    const scaleIds = new Set(scaleOf(data).map(p => p.id));
    assert.ok(data.tasks.every(t => scaleIds.has(t.priority)));
    assert.equal(dialogTask.priority, dialogPriority);
    assert.deepEqual(
      templateTasks.map(t => t.priority),
      template.tasks.map((_, i) => (i === 0 ? firstTemplatePriority : otherTemplatePriority)),
    );
  });
}
