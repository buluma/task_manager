/* Tests of the browser app's own action handlers, loaded by app-harness.js. UI modules have no tests of their own,
   so the wiring between the markup and the action tables is checked here. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, fields, listeners, page, S, emptyWorkspace } from './app-harness.js';
import { El } from './fake-dom.js';
import { TEAMS_SEED } from '../src/core/constants.js';
import { dOff } from '../src/core/utils.js';

const SRC = new URL('../src/', import.meta.url).pathname;
const sources = dir =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return e.name.endsWith('.js') && !e.name.endsWith('.test.js') ? [p] : [];
  });

/* Every handler name the markup can dispatch, and the table it is looked up in (events.js, keyboard.js). Names built
   at runtime (data-a="${act}") are not literal here; their literal sources, I('…') and act: '…', are. */
const WIRING = [
  [/data-a="([A-Za-z]+)"/g, 'A'],
  [/\bI\('([A-Za-z]+)'/g, 'A'],
  [/\bact: '([A-Za-z]+)'/g, 'A'],
  [/data-in="([A-Za-z]+)"/g, 'IN'],
  [/data-blur="([A-Za-z]+)"/g, 'BLUR'],
  [/data-dbl="([A-Za-z]+)"/g, 'DBL'],
  [/data-key-(?:mod-)?enter="([A-Za-z]+)"/g, 'KEY'],
];

test('every action the markup names has a handler in its action table', () => {
  const missing = [];
  let seen = 0;
  for (const file of sources(SRC)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [re, table] of WIRING)
      for (const [, name] of text.matchAll(re)) {
        seen++;
        if (typeof app[table][name] !== 'function') missing.push(`${table}.${name} (${path.relative(SRC, file)})`);
      }
  }
  assert.ok(seen > 300, `only ${seen} action names found: the patterns no longer match the markup`);
  assert.deepEqual([...new Set(missing)], []);
});

test('archiving a board column archives and logs each of its tasks, as archiving one task does', () => {
  const t = (id, status) => ({ id, key: id.toUpperCase(), project: 'p1', title: id, status, subtasks: [], deps: [], labels: [], order: 1 });
  S.data = { ...emptyWorkspace(), teams: TEAMS_SEED.map(x => ({ ...x })), tasks: [t('t1', 'done'), t('t2', 'done'), t('t3', 'todo')] };
  S.ui.pop = { key: 'p:p1' };
  app.A.colArchive({ dataset: { id: 'done' } });
  assert.deepEqual(
    S.data.tasks.map(x => [x.id, !!x.archived]),
    [
      ['t1', true],
      ['t2', true],
      ['t3', false],
    ],
  );
  assert.deepEqual(S.data.activity.map(a => [a.verb, a.task]).sort(), [
    ['archived', 't1'],
    ['archived', 't2'],
  ]);
});

for (const [name, filters, q, includesAll] of [
  ['a label filter', [{ f: 'labels', op: 'is', v: ['bug'] }], '', false],
  ['a search query', [], 'vis', false],
  ['no filter or search', [], '', true],
]) {
  test(`board column bulk actions respect the displayed cards with ${name}`, async () => {
    const { viewOf } = await import('../src/shell/view-engine.js');
    const key = 'p:p1';
    const t = (id, status, label) => ({ id, key: id.toUpperCase(), project: 'p1', title: id, status, subtasks: [], deps: [], labels: [label], order: 1 });
    const vis1 = t('vis1', 'todo', 'bug');
    const hid1 = t('hid1', 'todo', 'docs');
    const vis2 = t('vis2', 'done', 'bug');
    const hid2 = t('hid2', 'done', 'docs');
    S.data = { ...emptyWorkspace(), tasks: [vis1, hid1, vis2, hid2] };
    const view = viewOf(key);
    const previous = { filters: view.filters, q: view.q };
    Object.assign(view, { filters, q });
    try {
      S.ui.pop = { key };
      app.A.colArchive({ dataset: { id: 'done' } });
      S.ui.pop = { key };
      app.A.colDoneAll({ dataset: { id: 'todo' } });
      assert.deepEqual(
        { statuses: [vis1.status, hid1.status], archived: [!!vis2.archived, !!hid2.archived] },
        { statuses: ['done', includesAll ? 'done' : 'todo'], archived: [true, includesAll] },
      );
    } finally {
      Object.assign(view, previous);
    }
  });
}

test('Copy link copies a link to this server that opens the task or project', async () => {
  let copied;
  Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText: async s => (copied = s) }, configurable: true });
  globalThis.location = { origin: 'http://gr8r.example:8787', pathname: '/' };
  const p = { ...emptyWorkspace().projects[0] };
  S.data = {
    ...emptyWorkspace(),
    teams: TEAMS_SEED.map(x => ({ ...x })),
    projects: [p],
    tasks: [{ id: 't1', key: 'GR-12', project: p.id, title: 'x', status: 'todo', subtasks: [], deps: [], labels: [], order: 1 }],
  };
  const linkOf = async dataset => {
    app.A.copyLink({ dataset });
    await new Promise(r => setImmediate(r));
    return copied;
  };
  assert.equal(await linkOf({ id: 't1' }), 'http://gr8r.example:8787/#task/GR-12');
  assert.equal(await linkOf({ pid: p.id }), 'http://gr8r.example:8787/#project/gr');
  assert.equal(await linkOf({ id: p.id }), 'http://gr8r.example:8787/#project/gr');
});

test('the label picker and filter work on free-form labels, and on a built-in one spelled differently', async () => {
  const { matchF, FIELDS } = await import('../src/shell/view-engine.js');
  const t = { id: 't1', key: 'GR-1', project: 'p1', title: 'x', status: 'todo', subtasks: [], deps: [], labels: ['Bug', 'Improvement'], order: 1 };
  S.data = { ...emptyWorkspace(), teams: TEAMS_SEED.map(x => ({ ...x })), tasks: [t] };
  assert.ok(FIELDS.labels.opts().some(o => o.id === 'Improvement'));
  assert.ok(matchF(t, { f: 'labels', v: ['bug'] }));
  assert.ok(matchF(t, { f: 'labels', v: ['Improvement'] }));
  S.ui.pop = { type: 'labels', id: 't1' };
  app.A.popToggleLabel({ dataset: { v: 'bug' } });
  assert.deepEqual(S.data.tasks[0].labels, ['Improvement']);
  app.A.popToggleLabel({ dataset: { v: 'Feature' } });
  assert.deepEqual(S.data.tasks[0].labels, ['Improvement', 'Feature']);
});

test('due-date grouping keeps closed past-due tasks in Past', async () => {
  const { applyView, FIELDS, groupTasks, viewOf } = await import('../src/shell/view-engine.js');
  const makeTask = (id, status, due) => ({
    id,
    key: id.toUpperCase(),
    project: 'p1',
    title: status,
    status,
    subtasks: [],
    deps: [],
    labels: [],
    order: 1,
    created: 1,
    updated: 1,
    due,
  });
  const yesterday = dOff(-1);
  const today = dOff(0);
  const tasks = [
    makeTask('t1', 'todo', yesterday),
    makeTask('t2', 'done', yesterday),
    makeTask('t3', 'cancelled', yesterday),
    makeTask('t4', 'todo', today),
    makeTask('t5', 'done', today),
    makeTask('t6', 'cancelled', today),
  ];
  S.data = { ...emptyWorkspace(), tasks };
  const view = { ...viewOf('tasks'), group: 'due' };
  const visible = applyView(S.data.tasks, view);
  const groups = groupTasks(visible, view.group);
  const groupIds = name => groups.find(group => group.name === name)?.tasks.map(task => task.id);

  assert.deepEqual(groupIds('Past'), ['t2', 't3']);
  assert.deepEqual(groupIds('Overdue'), ['t1']);
  assert.deepEqual(new Set(groups.flatMap(group => group.tasks)), new Set(visible));
  assert.deepEqual(
    FIELDS.due.opts().find(option => option.id === 'past'),
    { id: 'past', name: 'Past' },
  );
});

test('due-date groups place today, tomorrow and eight days out in separate groups', async () => {
  const { groupTasks } = await import('../src/shell/view-engine.js');
  const today = { due: dOff(0), status: 'todo' };
  const tomorrow = { due: dOff(1), status: 'todo' };
  const later = { due: dOff(8), status: 'todo' };
  assert.deepEqual(
    groupTasks([today, tomorrow, later], 'due').map(({ name, tasks }) => ({ name, tasks })),
    [
      { name: 'Today', tasks: [today] },
      { name: 'Next 7 days', tasks: [tomorrow] },
      { name: 'Later', tasks: [later] },
    ],
  );
});

test('the next seven days due filter includes today', async () => {
  const { matchF } = await import('../src/shell/view-engine.js');
  assert.equal(matchF({ due: dOff(0), status: 'todo' }, { f: 'due', op: 'is', v: ['week'] }), true);
});

test('due-date groups separate overdue open tasks from past-due closed tasks', async () => {
  const { groupTasks } = await import('../src/shell/view-engine.js');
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

test('board columns keep the order the view sorts them in', async () => {
  const { applyView } = await import('../src/shell/view-engine.js');
  const { boardHtml } = await import('../src/views/board.js');
  const t = (id, order, created) => ({
    id,
    key: id.toUpperCase(),
    project: 'p1',
    title: id,
    status: 'done',
    subtasks: [],
    deps: [],
    labels: [],
    priority: 'none',
    order,
    created,
  });
  S.data = { ...emptyWorkspace(), teams: TEAMS_SEED.map(x => ({ ...x })), tasks: [t('t1', 1, 100), t('t2', 2, 300), t('t3', 3, 200)] };
  const cards = v => [...boardHtml(applyView(S.data.tasks, v), 'test').matchAll(/data-id="(t\d)"/g)].map(m => m[1]).filter((id, i, a) => a.indexOf(id) === i);
  const view = sort => ({ filters: [], q: '', sort, showDone: true });
  assert.deepEqual(cards(view({ f: 'manual', dir: 1 })), ['t1', 't2', 't3']);
  assert.deepEqual(cards(view({ f: 'created', dir: 1 })), ['t2', 't3', 't1']);
});

test('duplicating a task takes the next key number, without skipping one', () => {
  const p = { ...emptyWorkspace().projects[0], id: 'p1', key: 'GR', seq: 3 };
  const t = { id: 't1', key: 'GR-3', project: 'p1', title: 'Write', status: 'todo', subtasks: [], deps: [], labels: [], order: 1 };
  S.data = { ...emptyWorkspace(), teams: TEAMS_SEED.map(x => ({ ...x })), projects: [p], tasks: [t] };
  app.A.dupTask({ dataset: { id: 't1' } });
  const copy = S.data.tasks.find(x => x.id !== 't1');
  assert.equal(copy.key, 'GR-4');
  assert.equal(S.data.projects[0].seq, 4);
});

test('the New task dialog supplies default dates for both scheduled and backlog tasks', async () => {
  const p = { ...emptyWorkspace().projects[0] };
  S.data = { ...emptyWorkspace(), teams: TEAMS_SEED.map(x => ({ ...x })), projects: [p], tasks: [] };
  const create = (status, change = {}) => {
    S.ui.modals = [];
    app.A.newTask({ dataset: { project: p.id } });
    Object.assign(S.ui.form, { status, ...change });
    fields['#f-title'] = { value: `in ${status}` };
    app.A.submitTask();
    return S.data.tasks.at(-1);
  };
  const { dOff } = await import('../src/core/utils.js');
  const todo = create('todo');
  assert.deepEqual([todo.start, todo.due], [dOff(0), dOff(2)]);
  const backlog = create('backlog');
  assert.deepEqual([backlog.start, backlog.due], [dOff(0), dOff(2)]);
  const picked = create('backlog', { due: '2030-01-01' });
  assert.deepEqual([picked.start, picked.due], [dOff(0), '2030-01-01']);
  S.ui.modals = [];
  app.A.newTask({ dataset: { project: p.id } });
  S.ui.pop = { type: 'estimate', id: '__form' };
  app.A.popPick({ dataset: { v: '5d' } });
  fields['#f-title'] = { value: 'estimated' };
  app.A.submitTask();
  assert.deepEqual([S.data.tasks.at(-1).estimate, S.data.tasks.at(-1).due], ['5d', dOff(5)]);
});

test('mark all read leaves the other workspace unread', () => {
  S.data = emptyWorkspace();
  S.data.projects.push({ id: 'work', workspace: 'work', members: [] });
  S.data.tasks = [
    { id: 'personal', project: S.data.projects[0].id },
    { id: 'work', project: 'work' },
  ];
  S.data.notifs = [
    { id: 'p', task: 'personal', read: false },
    { id: 'w', task: 'work', read: false },
  ];
  const previous = S.ui.workspace;
  try {
    S.ui.workspace = 'personal';
    app.A.markAllRead();
    assert.deepEqual(
      S.data.notifs.map(n => n.read),
      [true, false],
    );
  } finally {
    S.ui.workspace = previous;
  }
});

test('comment search follows the selected workspace and excludes archived tasks', async () => {
  const { searchAll } = await import('../src/pages/search.js');
  S.data = emptyWorkspace();
  S.data.projects.push({ id: 'work', workspace: 'work', members: [] });
  S.data.tasks = [
    { id: 'personal', project: S.data.projects[0].id, title: 'x', desc: '' },
    { id: 'work', project: 'work', title: 'x', desc: '' },
    { id: 'archived', project: S.data.projects[0].id, archived: true, title: 'x', desc: '' },
  ];
  S.data.comments = S.data.tasks.map(t => ({ id: t.id, task: t.id, text: 'needle' }));
  const previous = S.ui.workspace;
  try {
    S.ui.workspace = 'personal';
    assert.deepEqual(
      searchAll('needle').comments.map(c => c.id),
      ['personal'],
    );
    S.ui.workspace = 'work';
    assert.deepEqual(
      searchAll('needle').comments.map(c => c.id),
      ['work'],
    );
  } finally {
    S.ui.workspace = previous;
  }
});

test("an image pasted or dropped into a comment box is uploaded and put into that task's draft as markdown", async () => {
  let inserted;
  const box = Object.assign(new El('', { in: 'draft', id: 't1' }), {
    value: 'look',
    setSelectionRange() {
      inserted.resolve();
    },
  });
  const other = Object.assign(new El('', { in: 'draft', id: 't2' }), { value: '', setSelectionRange() {} });
  page.root = new El('', {}, [other, box]);
  S.ui.drafts = { t1: 'look' };
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (route, init) => {
    sent.push([route, init.headers['content-type'], init.body.name]);
    return { ok: true, json: async () => ({ file: { url: `/files/${init.body.name}` } }) };
  };
  const fire = (type, e) => {
    let prevented = false;
    for (const fn of listeners[type] || []) fn({ target: box, preventDefault: () => (prevented = true), ...e });
    return prevented;
  };
  try {
    assert.equal(fire('paste', { clipboardData: { files: [] } }), false, 'pasting text is left to the browser');
    inserted = Promise.withResolvers();
    assert.equal(fire('paste', { clipboardData: { files: [{ name: 'shot.png', type: 'image/png', size: 10 }] } }), true);
    await inserted.promise;
    assert.equal(S.ui.drafts.t1, 'look\n![shot.png](/files/shot.png)');
    assert.equal(box.value, S.ui.drafts.t1);
    assert.equal(other.value, '', "another task's box is untouched");

    const dropped = [
      { name: 'x.svg', type: 'image/svg+xml', size: 10 },
      { name: 'b.webp', type: 'image/webp', size: 10 },
    ];
    inserted = Promise.withResolvers();
    assert.equal(fire('drop', { dataTransfer: { files: dropped, types: ['Files'] } }), true);
    await inserted.promise;
    assert.equal(S.ui.drafts.t1, 'look\n![shot.png](/files/shot.png)\n![b.webp](/files/b.webp)');
    assert.deepEqual(sent, [
      ['/api/files', 'image/png', 'shot.png'],
      ['/api/files', 'image/webp', 'b.webp'],
    ]);
  } finally {
    globalThis.fetch = realFetch;
    page.root = null;
  }
});

test("an image pasted or dropped into the description editor is uploaded and added to that task's description", async () => {
  const ed = new El('rte-body', { rte: 't1' });
  page.root = new El('', {}, [ed]);
  S.ui.drafts = {};
  S.data = {
    ...emptyWorkspace(),
    tasks: [{ id: 't1', key: 'GR-1', project: 'p1', title: 'x', status: 'todo', desc: '<p>look</p>', subtasks: [], deps: [], labels: [], order: 1 }],
  };
  let inserted;
  let description = S.data.tasks[0].desc;
  Object.defineProperty(S.data.tasks[0], 'desc', {
    enumerable: true,
    get: () => description,
    set(value) {
      description = value;
      inserted.resolve();
    },
  });
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (route, init) => {
    sent.push([route, init.headers['content-type'], init.body.name]);
    return { ok: true, json: async () => ({ file: { url: `/files/${init.body.name}` } }) };
  };
  const fire = (type, e) => {
    let prevented = false;
    for (const fn of listeners[type] || []) fn({ target: ed, preventDefault: () => (prevented = true), ...e });
    return prevented;
  };
  try {
    assert.equal(fire('paste', { clipboardData: { files: [] } }), false, 'pasting text is left to the browser');
    inserted = Promise.withResolvers();
    assert.equal(fire('paste', { clipboardData: { files: [{ name: 'shot.png', type: 'image/png', size: 10 }] } }), true);
    await inserted.promise;
    // the editor is not focused here, so the image goes at the end
    assert.equal(S.data.tasks[0].desc, '<p>look</p><p><img src="/files/shot.png" alt="shot.png" loading="lazy"></p>');
    const dropped = [
      { name: 'x.svg', type: 'image/svg+xml', size: 10 },
      { name: 'b.webp', type: 'image/webp', size: 10 },
    ];
    assert.equal(fire('dragover', { dataTransfer: { types: ['Files'] } }), true);
    inserted = Promise.withResolvers();
    assert.equal(fire('drop', { dataTransfer: { files: dropped, types: ['Files'] } }), true);
    await inserted.promise;
    assert.match(S.data.tasks[0].desc, /<p><img src="\/files\/b.webp" alt="b.webp" loading="lazy"><\/p>$/);
    assert.deepEqual(sent, [
      ['/api/files', 'image/png', 'shot.png'],
      ['/api/files', 'image/webp', 'b.webp'],
    ]);
    assert.equal(S.ui.drafts.t1, undefined, 'no comment draft is touched');
  } finally {
    globalThis.fetch = realFetch;
    page.root = null;
  }
});

test('the project Notes tab can add, edit and delete notes and document links', async () => {
  const { pageProject, PTABS } = await import('../src/pages/project.js');
  const p = { ...emptyWorkspace().projects[0] };
  S.data = { ...emptyWorkspace(), projects: [p] };
  S.ui.route = 'project';
  S.ui.params = { id: p.id, tab: 'notes' };
  S.ui.modals = [];
  const submit = () => listeners.submit[0]({ target: { dataset: { submit: 'submitProjectNote' } }, preventDefault() {} });
  try {
    assert.equal(PTABS[PTABS.findIndex(([id]) => id === 'activity') - 1][0], 'notes');
    assert.match(pageProject(), /No notes yet/);
    app.A.editProjectNote({ dataset: { id: p.id } });
    fields['#note-title'] = { value: '  Design  ' };
    fields['#note-body'] = { value: '<b>Draft</b>\nSecond line' };
    fields['#note-url'] = { value: 'https://example.com/design' };
    submit();
    const [note] = p.notes;
    assert.equal(S.ui.modals.length, 0);
    assert.equal(note.title, 'Design');
    assert.equal(note.by, S.data.me);
    assert.ok(pageProject().includes(S.data.members.find(m => m.id === note.by).name));
    assert.match(pageProject(), /&lt;b&gt;Draft&lt;\/b&gt;\nSecond line/);
    assert.match(pageProject(), /href="https:\/\/example\.com\/design"/);

    app.A.editProjectNote({ dataset: { id: p.id, note: note.id } });
    fields['#note-title'].value = 'Design v2';
    fields['#note-url'] = { value: 'javascript:alert(1)', focus() {} };
    submit();
    assert.equal(p.notes[0].title, 'Design');
    assert.equal(S.ui.modals.length, 1);
    fields['#note-url'].value = '';
    submit();
    assert.equal(p.notes[0].id, note.id);
    assert.equal(p.notes[0].title, 'Design v2');
    assert.equal(p.notes[0].by, note.by);
    assert.doesNotMatch(pageProject(), /Open document/);

    app.A.deleteProjectNote({ dataset: { id: p.id, note: note.id } });
    assert.equal(p.notes.length, 1);
    app.A.confirmOk();
    assert.match(pageProject(), /No notes yet/);
  } finally {
    for (const id of ['#note-title', '#note-body', '#note-url']) delete fields[id];
    S.ui.modals = [];
  }
});
