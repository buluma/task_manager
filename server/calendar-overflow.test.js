import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { S, emptyWorkspace } from './app-harness.js';

const { pageMyTasks } = await import('../src/pages/my-tasks.js');
const { calendarHtml, pageWsCalendar } = await import('../src/views/calendar.js');
const { popHtml } = await import('../src/overlays/popovers.js');
const { viewOf } = await import('../src/shell/view-engine.js');
const { iso, TODAY } = await import('../src/core/utils.js');

const date = iso(TODAY);
const mine = ['mine1', 'mine2', 'mine3', 'mine4'];

beforeEach(() => {
  S.data = emptyWorkspace();
  const [project] = S.data.projects;
  S.data.projects.push({ ...project, id: 'p2', key: 'OT', name: 'Other', members: ['m1', 'm2'] });
  S.data.projOrder.push('p2');
  S.data.members.push({ ...S.data.members[0], id: 'm2', name: 'Other person' });
  S.data.tasks = [...mine, 'theirs1', 'theirs2'].map(id => ({
    id,
    title: id,
    assignee: mine.includes(id) ? 'm1' : 'm2',
    project: id === 'theirs2' ? 'p2' : 'p1',
    status: 'todo',
    priority: 'medium',
    due: date,
    labels: [],
    subtasks: [],
    deps: [],
    created: 0,
    updated: 0,
  }));
  S.data.events = [
    { id: 'e1', title: 'First project event', date, time: '09:00', project: 'p1' },
    { id: 'e2', title: 'Other project event', date, time: '10:00', project: 'p2' },
  ];
  S.views = {};
  Object.assign(S.ui, { calMode: 'month', calDate: date, myView: 'calendar', workspace: 'personal' });
});

function daylist(calendar, count) {
  const button = calendar.match(/<button class="cmore"[^>]*data-date="([^"]+)" data-key="([^"]*)">([^<]+)<\/button>/);
  assert.ok(button);
  assert.equal(button[1], date);
  assert.equal(button[3], `+${count} more`);
  return popHtml({ type: 'daylist', date: button[1], key: button[2], x: 0, y: 0 });
}

const tasksIn = html => [...html.matchAll(/data-a="openTask" data-id="([^"]+)"/g)].map(match => match[1]);
const eventsIn = html => [...html.matchAll(/data-tab="calendar"><svg[^>]*>.*?<\/svg>([^<]+)<span/g)].map(match => match[1]);

test('My Tasks overflow lists only my tasks and no events', () => {
  const pop = daylist(pageMyTasks(), 1);
  assert.deepEqual(tasksIn(pop), mine);
  assert.deepEqual(eventsIn(pop), []);
});

test('project calendar overflow lists only that project’s tasks and events', () => {
  const tasks = S.data.tasks.filter(t => t.project === 'p1');
  const pop = daylist(calendarHtml(tasks, { key: 'p:p1:calendar', project: 'p1', events: true }), 3);
  assert.deepEqual(tasksIn(pop), [...mine, 'theirs1']);
  assert.deepEqual(eventsIn(pop), ['First project event']);
});

test('workspace overflow follows the calendar filters on each render', () => {
  const unfiltered = daylist(pageWsCalendar(), 5);
  assert.deepEqual(tasksIn(unfiltered), [...mine, 'theirs1', 'theirs2']);
  assert.deepEqual(eventsIn(unfiltered), ['First project event', 'Other project event']);

  viewOf('cal').filters = [{ f: 'assignee', op: 'is', v: ['m1'] }];
  const filtered = daylist(pageWsCalendar(), 3);
  assert.deepEqual(tasksIn(filtered), mine);
  assert.deepEqual(eventsIn(filtered), ['First project event', 'Other project event']);

  viewOf('cal').filters = [];
  S.data.projects[1].workspace = 'work';
  const personal = daylist(pageWsCalendar(), 3);
  assert.deepEqual(tasksIn(personal), [...mine, 'theirs1']);
  assert.deepEqual(eventsIn(personal), ['First project event']);
});
