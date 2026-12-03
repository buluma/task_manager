import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addLabel, removeLabel } from '../src/core/labels.js';
import { removeLevel } from '../src/core/priorities.js';
import { workspaceViewDraft, workspaceViewKey } from '../src/core/workspace-views.js';
import { mergeState } from '../src/core/merge.js';
import { normalizeState, STATE_VERSION } from './state.js';

const legacy = () => ({
  data: {
    me: 'm1',
    members: [{ id: 'm1', name: 'Me' }],
    projects: [{ id: 'p1', key: 'GR', name: 'Tasks' }],
    tasks: [{ id: 't1', key: 'GR-1', project: 'p1', title: 'One', status: 'todo' }],
  },
});

test('unversioned workspaces migrate without mutating their input and migration is idempotent', () => {
  const original = legacy();
  const state = normalizeState(original);
  assert.equal(state.schemaVersion, STATE_VERSION);
  assert.equal(original.schemaVersion, undefined);
  assert.deepEqual(state.data.tasks[0].subtasks, []);
  assert.deepEqual(state.data.projOrder, ['p1']);
  assert.deepEqual(state.data.comments, []);
  assert.deepEqual(state.views, {});
  assert.deepEqual(normalizeState(state), state);
});

test('invalid shapes, duplicate identities and broken task references are rejected', () => {
  const cases = [
    [
      s => {
        s.data.tasks = 'bad';
      },
      /data.tasks/,
    ],
    [
      s => {
        delete s.data.projects;
      },
      /data.projects/,
    ],
    [
      s => {
        s.data.members = {};
      },
      /data.members/,
    ],
    [
      s => {
        s.data.me = 'missing';
      },
      /data.me/,
    ],
    [
      s => {
        s.data.tasks.push(structuredClone(s.data.tasks[0]));
      },
      /duplicate id/,
    ],
    [
      s => {
        s.data.projects.push({ ...s.data.projects[0], id: 'p2' });
      },
      /duplicate project key/,
    ],
    [
      s => {
        s.data.tasks.push({ ...s.data.tasks[0], id: 't2' });
      },
      /duplicate task key/,
    ],
    [
      s => {
        s.data.tasks[0].project = 'missing';
      },
      /task.project/,
    ],
    [
      s => {
        s.data.tasks[0].assignee = 'missing';
      },
      /task.assignee/,
    ],
    [
      s => {
        s.data.tasks[0].status = 'wat';
      },
      /task.status/,
    ],
    [
      s => {
        s.data.tasks[0].labels = 'bad';
      },
      /task.labels/,
    ],
    [
      s => {
        s.data.tasks[0].deps = ['missing'];
      },
      /task.deps/,
    ],
    [
      s => {
        s.data.tasks[0].due = '2026-02-30';
      },
      /task.due/,
    ],
    [
      s => {
        s.data.tasks[0].subtasks = [{ id: 's1', title: 'Sub', done: 'yes' }];
      },
      /subtask.done/,
    ],
    [
      s => {
        s.data.comments = [{ id: 'c1', task: 'missing', text: 'x' }];
      },
      /comment.task/,
    ],
    [
      s => {
        s.prefs = { name: {} };
      },
      /prefs.name/,
    ],
    [
      s => {
        s.views = { tasks: { filters: [null] } };
      },
      /filters/,
    ],
    [
      s => {
        s.schemaVersion = STATE_VERSION + 1;
      },
      /unsupported workspace version/,
    ],
  ];
  for (const [change, error] of cases) {
    const state = legacy();
    change(state);
    assert.throws(() => normalizeState(state), error);
  }
});

test('current-version workspaces cannot silently lose required collections', () => {
  const state = normalizeState(legacy());
  delete state.data.comments;
  assert.throws(() => normalizeState(state), /data.comments/);
});

test('historical activity and Inbox references can outlive their task or author', () => {
  const state = legacy();
  state.data.activity = [{ id: 'a1', task: 'purged', by: 'removed', verb: 'completed' }];
  state.data.notifs = [{ id: 'n1', task: 'purged', by: 'removed', text: 'completed' }];
  assert.doesNotThrow(() => normalizeState(state));
});

test('project notes survive storage and concurrent additions to legacy projects', () => {
  const base = normalizeState(legacy());
  const mine = structuredClone(base);
  const theirs = structuredClone(base);
  const note = { id: 'n1', title: 'Kickoff', body: 'First line\nSecond line', url: '' };
  const document = { id: 'n2', title: 'Spec', body: '', url: 'https://example.com/spec' };
  mine.data.projects[0].notes = [note];
  theirs.data.projects[0].notes = [document];
  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(normalizeState(state).data.projects[0].notes, [note, document]);
});

test('workspace storage refuses invalid project notes and unsafe document links', () => {
  const state = normalizeState(legacy());
  const note = { id: 'n1', title: 'Spec', body: '', url: 'https://example.com/spec' };
  for (const notes of [[note, note], [{ ...note, title: ' ' }], [{ ...note, body: null }], [{ ...note, url: 'javascript:alert(1)' }]]) {
    state.data.projects[0].notes = notes;
    assert.throws(() => normalizeState(state), /project.notes/);
  }
});

test('the runner pause is optional, and a malformed one is rejected', () => {
  assert.equal(normalizeState(legacy()).data.runner, undefined);
  const paused = legacy();
  paused.data.runner = { paused: true, pausedAt: 1, pausedBy: 'm1', state: 'paused', reportedAt: 2 };
  assert.deepEqual(normalizeState(paused).data.runner, paused.data.runner);
  for (const [runner, path] of [
    ['yes', /data\.runner/],
    [{ paused: 'yes' }, /data\.runner\.paused/],
    [{ state: 'pausing' }, /data\.runner\.state/],
    [{ pausedAt: 'now' }, /data\.runner\.pausedAt/],
    [{ reportedAt: 1.5 }, /data\.runner\.reportedAt/],
    [{ pausedBy: 7 }, /data\.runner\.pausedBy/],
  ]) {
    const state = legacy();
    state.data.runner = runner;
    assert.throws(() => normalizeState(state), path, JSON.stringify(runner));
  }
});

const workspaceView = {
  id: 'queue',
  name: 'Overdue',
  project: null,
  workspace: 'work',
  layout: 'table',
  visibleColumns: ['title', 'due', 'project'],
  filters: [{ f: 'due', op: 'is', v: ['overdue'] }],
  sort: { f: 'due', dir: 1 },
  group: 'project',
};

test('workspace saved views validate scope, layout and columns', () => {
  const input = legacy();
  input.data.savedViews = [workspaceView];
  assert.deepEqual(normalizeState(input).data.savedViews, [workspaceView]);
  for (const [patch, error] of [
    [{ workspace: 'unknown' }, /workspace/],
    [{ workspace: undefined }, /workspace/],
    [{ project: 'p1' }, /project/],
    [{ layout: 'calendar' }, /layout/],
    [{ visibleColumns: 'title' }, /visibleColumns/],
    [{ visibleColumns: ['title', 1] }, /visibleColumns/],
    [{ visibleColumns: ['title', 'unknown'] }, /visibleColumns/],
  ]) {
    input.data.savedViews = [{ ...workspaceView, ...patch }];
    assert.throws(() => normalizeState(input), error);
  }
});

test('workspace records and drafts merge independently and retain their settings after reload', () => {
  const input = legacy();
  const project = { id: 'project-view', project: 'p1', name: 'Project filter', type: 'list', filters: [] };
  input.data.savedViews = [project, workspaceView];
  const base = normalizeState(input);
  const mine = structuredClone(base);
  const theirs = structuredClone(base);
  const key = workspaceViewKey(workspaceView.id);
  mine.views[key] = { ...workspaceViewDraft(workspaceView), group: 'none' };
  mine.data.savedViews[0].name = 'Renamed project filter';
  const personal = { ...workspaceView, id: 'personal-queue', workspace: 'personal', layout: 'board' };
  theirs.data.savedViews.push(personal);
  theirs.data.savedViews[1].name = 'Work overdue';

  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.deepEqual(conflicts, []);
  const loaded = normalizeState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(loaded.data.savedViews, [{ ...project, name: 'Renamed project filter' }, { ...workspaceView, name: 'Work overdue' }, personal]);
  assert.deepEqual(loaded.views[key], mine.views[key]);
});

test('concurrent saves with matching names preserve both views with unique names per scope', () => {
  const base = normalizeState(legacy());
  const mine = structuredClone(base);
  const theirs = structuredClone(base);
  mine.data.savedViews.push({ ...workspaceView, id: 'mine', name: 'OVERDUE' });
  theirs.data.savedViews.push(workspaceView);
  assert.throws(() => normalizeState({ ...base, data: { ...base.data, savedViews: [...theirs.data.savedViews, ...mine.data.savedViews] } }), /duplicate name/);

  const { state, conflicts } = mergeState(base, mine, theirs);
  assert.deepEqual(conflicts, [['data', 'savedViews', 'mine', 'name']]);
  const saved = normalizeState(state).data.savedViews;
  assert.equal(saved.find(view => view.id === 'mine').name, 'OVERDUE (2)');
  assert.deepEqual(
    saved.find(view => view.id === workspaceView.id),
    workspaceView,
  );
});

test('label and priority deletion clean workspace records and their synced drafts', () => {
  const state = normalizeState(legacy());
  const label = addLabel(state.data, { name: 'Ops', color: 'blue' });
  const saved = {
    ...workspaceView,
    filters: [{ f: 'labels', op: 'is', v: [label.id] }, { f: 'priority', op: 'is', v: ['urgent', 'high'] }, ...workspaceView.filters],
  };
  state.data.savedViews.push(saved);
  const draft = (state.views[workspaceViewKey(saved.id)] = workspaceViewDraft(saved));
  removeLabel(state.data, label.id, 0, state.views);
  removeLevel(state.data, 'urgent', 'none', 0, state.views);
  const expected = [{ f: 'priority', op: 'is', v: ['high'] }, ...workspaceView.filters];
  assert.deepEqual(saved.filters, expected);
  assert.deepEqual(draft.filters, expected);
});
