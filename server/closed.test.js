import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bringBack, dropStored, emptyClosed, findStored, moveClosed, reconcileSave, withStored } from './closed.js';

const DAY = 864e5;
const NOW = Date.UTC(2026, 10, 28, 12);
const ago = d => NOW - d * DAY;
const task = (id, extra = {}) => ({
  id,
  key: `GR-${id.slice(1)}`,
  project: 'p1',
  title: id,
  status: 'done',
  assignee: 'm1',
  priority: 'none',
  labels: [],
  subtasks: [],
  deps: [],
  closedAt: ago(40),
  ...extra,
});
const workspace = () => ({
  me: 'm1',
  members: [{ id: 'm1', name: 'Me' }],
  projects: [{ id: 'p1', key: 'GR', name: 'Tasks' }],
  tasks: [
    task('t1'),
    task('t2', { status: 'cancelled' }),
    task('t3', { closedAt: ago(10) }),
    task('t4', { archived: true }),
    task('t5', { status: 'todo', closedAt: null, deps: ['t1', 't3'] }),
    task('t6', { closedAt: undefined }),
  ],
  comments: [
    { id: 'c1', task: 't1', text: 'old' },
    { id: 'c5', task: 't5', text: 'open' },
  ],
  notifs: [
    { id: 'n1', task: 't1', read: false },
    { id: 'n5', task: 't5', read: false },
  ],
});
const ids = list => list.map(x => x.id);

test('tasks closed longer than the cutoff move out with their comments; archived, recent and undated ones stay', () => {
  const data = workspace();
  const store = emptyClosed();
  assert.deepEqual(moveClosed(data, store, NOW, 30), ['GR-1', 'GR-2']);
  assert.deepEqual(ids(data.tasks), ['t3', 't4', 't5', 't6']);
  assert.deepEqual(ids(store.tasks), ['t1', 't2']);
  assert.deepEqual(ids(data.comments), ['c5']);
  assert.deepEqual(ids(store.comments), ['c1']);
  assert.deepEqual(data.tasks.find(t => t.id === 't5').deps, ['t3'], 'a dependency on a moved (closed) task no longer blocks');
  assert.equal(data.notifs[0].project, 'p1', 'an Inbox item for a moved task keeps its project');
  assert.equal(data.notifs[1].project, undefined);
  assert.deepEqual(moveClosed(data, store, NOW, 30), [], 'a second run moves nothing');
});

test('a task already in the store (left there by a crash) is replaced, not duplicated', () => {
  const data = workspace();
  const store = { tasks: [task('t1', { title: 'stale copy' })], comments: [{ id: 'c1', task: 't1', text: 'stale' }] };
  moveClosed(data, store, NOW, 30);
  assert.deepEqual(ids(store.tasks), ['t1', 't2']);
  assert.equal(store.tasks[0].title, 't1');
  assert.deepEqual(store.comments, [{ id: 'c1', task: 't1', text: 'old' }]);
});

test('a write brings a stored task back with its comments, fixing references that no longer resolve', () => {
  const data = workspace();
  const store = emptyClosed();
  moveClosed(data, store, NOW, 30);
  store.tasks[0].assignee = 'gone-member';
  store.tasks[0].priority = 'deleted-level';
  store.tasks[0].deps = ['t3', 't-purged'];
  const t = bringBack(data, store, findStored(store, 'gr-1'));
  assert.equal(t.id, 't1');
  assert.ok(data.tasks.some(x => x.id === 't1'));
  assert.deepEqual(ids(data.comments.filter(c => c.task === 't1')), ['c1']);
  assert.equal(t.assignee, null);
  assert.equal(t.priority, 'none');
  assert.deepEqual(t.deps, ['t3']);
  dropStored(store, ['t1']);
  assert.deepEqual(ids(store.tasks), ['t2']);
  assert.deepEqual(store.comments, []);
});

test('bringing a task back refuses when its project is gone or its key is taken', () => {
  const data = workspace();
  const store = emptyClosed();
  moveClosed(data, store, NOW, 30);
  assert.throws(
    () => bringBack({ ...data, projects: [] }, store, store.tasks[0]),
    e => e.status === 409 && /project/.test(e.message),
  );
  data.tasks.push(task('t9', { key: 'GR-1', status: 'todo' }));
  assert.throws(
    () => bringBack(data, store, store.tasks[0]),
    e => e.status === 409 && /GR-1/.test(e.message),
  );
});

test('findStored and withStored answer reads for a moved key without changing anything', () => {
  const data = workspace();
  const store = emptyClosed();
  moveClosed(data, store, NOW, 30);
  assert.equal(findStored(store, 'GR-404'), null);
  const view = withStored(data, store, 'GR-1');
  assert.ok(view.tasks.some(t => t.id === 't1'));
  assert.ok(view.comments.some(c => c.id === 'c1'));
  assert.ok(!data.tasks.some(t => t.id === 't1'), 'the state itself is untouched');
  assert.equal(withStored(data, store, 'GR-5'), data, 'a key still in the state reads the state');
});

test('a save from a tab that still holds moved tasks: closed ones go back to the store with new comments, reopened ones stay', () => {
  const data = workspace();
  const store = emptyClosed();
  const tab = structuredClone(data); // loaded before the move
  moveClosed(data, store, NOW, 30);
  tab.tasks.find(t => t.id === 't2').status = 'todo'; // reopened in the tab
  tab.tasks.find(t => t.id === 't1').title = 'renamed while closed';
  tab.comments.push({ id: 'c-new', task: 't1', text: 'commented after the move' });
  store.comments.push({ id: 'c2', task: 't2', text: 'stored comment on t2' });
  const reopened = reconcileSave(tab, store);
  assert.deepEqual(reopened, ['t2']);
  assert.ok(!tab.tasks.some(t => t.id === 't1'), 'still closed: it leaves the save');
  assert.equal(findStored(store, 'GR-1').title, 'renamed while closed', "the save's version is kept");
  assert.deepEqual(ids(store.comments.filter(c => c.task === 't1')).sort(), ['c-new', 'c1']);
  assert.ok(
    tab.tasks.some(t => t.id === 't2'),
    'reopened: it stays in the save',
  );
  assert.ok(
    tab.comments.some(c => c.id === 'c2'),
    '...and gets its stored comments back',
  );
  assert.deepEqual(tab.tasks.find(t => t.id === 't5').deps, ['t3']);
  assert.equal(tab.notifs[0].project, 'p1');
});

test('a save that holds no moved tasks still drops dependencies on stored ones', () => {
  const data = workspace();
  const store = emptyClosed();
  moveClosed(data, store, NOW, 30);
  const tab = structuredClone(data);
  tab.tasks.find(t => t.id === 't5').deps = ['t1', 't3'];
  assert.deepEqual(reconcileSave(tab, store), []);
  assert.deepEqual(tab.tasks.find(t => t.id === 't5').deps, ['t3']);
});

test('searchStored finds moved tasks by project and text, newest closed first, with a total', async () => {
  const { searchStored } = await import('./closed.js');
  const data = workspace();
  data.projects.push({ id: 'p2', key: 'OPS', name: 'Ops' });
  const store = {
    tasks: [
      task('t1', { title: 'Write report', closedAt: ago(40) }),
      task('t2', { title: 'Fix login', desc: '<p>the <b>report</b> page</p>', closedAt: ago(35) }),
      task('t3', { project: 'p2', key: 'OPS-1', title: 'Rotate keys', closedAt: ago(50) }),
    ],
    comments: [],
  };
  assert.deepEqual(
    searchStored(store, data, {}).tasks.map(t => t.key),
    ['GR-2', 'GR-1', 'OPS-1'],
  );
  assert.deepEqual(
    searchStored(store, data, { q: 'report' }).tasks.map(t => t.key),
    ['GR-2', 'GR-1'],
  );
  assert.deepEqual(
    searchStored(store, data, { q: 'ops-1' }).tasks.map(t => t.key),
    ['OPS-1'],
  );
  assert.deepEqual(
    searchStored(store, data, { project: 'OPS' }).tasks.map(t => t.key),
    ['OPS-1'],
  );
  const page = searchStored(store, data, { limit: 1 });
  assert.equal(page.total, 3);
  assert.equal(page.tasks.length, 1);
  assert.equal(page.tasks[0].desc, undefined, 'a list sends no descriptions');
});

test('searchStored returns all moved tasks with current or past membership in a cycle', async () => {
  const { searchStored } = await import('./closed.js');
  const cycle = '2026-10-05';
  const later = '2026-10-19';
  const matches = Array.from({ length: 205 }, (_, i) => task(`t${i + 10}`, i % 2 ? { cycle } : { cycle: later, past: [cycle, '2026-10-12'] }));
  const store = { tasks: [...matches, task('t1', { cycle: later }), task('t2')], comments: [] };
  const result = searchStored(store, workspace(), { cycle, project: 'GR', limit: 200 });
  assert.equal(result.total, matches.length);
  assert.deepEqual(
    result.tasks.map(t => t.id),
    matches.map(t => t.id),
  );
});
