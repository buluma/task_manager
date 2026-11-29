import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readConfig, queueTasks } from './eligibility.js';
import { createNotification } from '../server/notifications.js';

const config = { OPS: { repo: 'owner/ops', clone: 'https://github.com/owner/ops.git', base: 'main', test: 'bun run test' } };
const project = { id: 'p1', key: 'OPS', repo: 'Owner/Ops', agentPickup: true };
const task = { id: 't1', key: 'OPS-1', project: 'p1', status: 'todo', labels: ['Agent-ready'], deps: [] };
const dependency = { ...task, id: 't2', key: 'OPS-2', labels: [] };

test('config must be private and contain complete project entries', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gr8r-runner-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = join(dir, 'config.json');
  await writeFile(file, JSON.stringify(config), { mode: 0o600 });
  assert.deepEqual(await readConfig(file), config);
  await writeFile(file, JSON.stringify({ OPS: { ...config.OPS, toolchain: { node: 'relative', bun: '/bin/bun', cache: '/cache' } } }));
  await assert.rejects(readConfig(file), /Invalid runner toolchain/);
  const toolchain = { node: '/bin/node', bun: '/bin/bun', cache: '/cache' };
  const withPostInstall = { OPS: { ...config.OPS, toolchain: { ...toolchain, postInstall: 'node scripts/postinstall.js' } } };
  await writeFile(file, JSON.stringify(withPostInstall));
  assert.deepEqual(await readConfig(file), withPostInstall);
  for (const postInstall of ['', '   ', 3, 'x'.repeat(1001)]) {
    await writeFile(file, JSON.stringify({ OPS: { ...config.OPS, toolchain: { ...toolchain, postInstall } } }));
    await assert.rejects(readConfig(file), /postInstall/);
  }
  for (const routing of ['off', 'shadow', 'on']) {
    await writeFile(file, JSON.stringify({ OPS: { ...config.OPS, routing } }));
    assert.equal((await readConfig(file)).OPS.routing, routing);
  }
  for (const routing of ['', 'ON', true, null]) {
    await writeFile(file, JSON.stringify({ OPS: { ...config.OPS, routing } }));
    await assert.rejects(readConfig(file), /Invalid runner routing for OPS/);
  }
  await writeFile(file, JSON.stringify(config));
  await chmod(file, 0o640);
  await assert.rejects(readConfig(file), /group or world/);
  await chmod(file, 0o600);
  await writeFile(file, JSON.stringify({ OPS: { repo: 'owner/ops' } }));
  await assert.rejects(readConfig(file), /OPS/);
});

for (const [name, patch, projectPatch, cfg] of [
  ['unmarked', { labels: [] }],
  ['backlog', { status: 'backlog' }],
  ['closed', { status: 'done' }],
  ['archived', { archived: true }],
  ['dependency open', { deps: ['t2'] }],
  ['dependency missing', { deps: ['missing'] }],
  ['project archived', {}, { archived: true }],
  ['project has not opted in', {}, { agentPickup: undefined }],
  ['project missing a repo', {}, { repo: null }],
  ['project repo differs', {}, { repo: 'owner/other' }],
  ['project absent from config', {}, {}, {}],
]) {
  test(name + ' stays outside the pickup queue', async () => {
    const notices = [];
    const data = { projects: [{ ...project, ...projectPatch }], tasks: [{ ...task, ...patch }, dependency] };
    assert.deepEqual(await queueTasks(data, cfg ?? config, notice => notices.push(notice)), []);
    assert.equal(notices.length, ['unmarked', 'backlog', 'closed', 'archived'].includes(name) ? 0 : 1);
  });
}

for (const status of ['done', 'cancelled']) {
  test('dependency ' + status + ' allows pickup', async () => {
    const candidate = { ...task, deps: ['t2'] };
    const data = { projects: [project], tasks: [candidate, { ...dependency, status }] };
    assert.deepEqual(await queueTasks(data, config, () => assert.fail('unexpected notice')), [candidate]);
  });
}

test('escalation is deduplicated after retries, reading the item and a task key change', async () => {
  const data = { me: 'm1', actor: 'agent-codex', projects: [{ ...project, agentPickup: false }], tasks: [{ ...task }] };
  const notify = body => createNotification(data, body, 1);
  await queueTasks(data, config, notify);
  data.notifs[0].read = true;
  data.tasks[0].key = 'OPS-3';
  await queueTasks(data, config, notify);
  assert.equal(data.notifs.length, 1);
  assert.equal(data.notifs[0].type, 'needs');
  assert.match(data.notifs[0].snippet, /Enable agent pickup/);
  assert.equal(data.notifs[0].read, true);

  data.projects[0].agentPickup = true;
  data.projects[0].repo = 'owner/other';
  await queueTasks(data, config, notify);
  assert.equal(data.notifs.length, 1);
  assert.equal(data.notifs[0].read, false);
  assert.match(data.notifs[0].snippet, /runner allowlist/);
});

test('a ready task waiting on an unfinished dependency tells the owner once, and again when the dependency moves', async () => {
  const data = {
    me: 'm1',
    actor: 'agent-runner',
    projects: [project],
    tasks: [
      { ...task, deps: ['t2'] },
      { ...dependency, status: 'progress' },
    ],
  };
  const notify = body => createNotification(data, body, 1);
  assert.deepEqual(await queueTasks(data, config, notify), []);
  assert.equal(data.notifs.length, 1);
  assert.equal(data.notifs[0].type, 'needs');
  assert.equal(data.notifs[0].dedupeKey, 'runner-waiting');
  assert.match(data.notifs[0].snippet, /Waiting for OPS-2 \(progress\) before pickup/);
  data.notifs[0].read = true;
  await queueTasks(data, config, notify);
  assert.equal(data.notifs.length, 1);
  assert.equal(data.notifs[0].read, true);

  // A PR held in Review, for example on a private repo whose CI cannot run, is the stall this makes visible.
  data.tasks[1].status = 'review';
  await queueTasks(data, config, notify);
  assert.equal(data.notifs.length, 1);
  assert.equal(data.notifs[0].read, false);
  assert.match(data.notifs[0].snippet, /OPS-2 \(review\)/);

  data.tasks[1].status = 'done';
  assert.deepEqual(
    (await queueTasks(data, config, notify)).map(t => t.key),
    ['OPS-1'],
  );
});

test('a dependency the runner will pick up itself is not reported, but every other open dependency is', async () => {
  const notices = [];
  const queuedDependency = { ...dependency, labels: ['agent-ready'] };
  const archivedDependency = { ...dependency, id: 't3', key: 'OPS-3', status: 'review', archived: true };
  const waiting = { ...task, deps: ['t2'] };
  let data = { projects: [project], tasks: [waiting, queuedDependency] };
  assert.deepEqual(await queueTasks(data, config, notice => notices.push(notice)), [queuedDependency]);
  assert.deepEqual(notices, []);
  data = { projects: [project], tasks: [{ ...waiting, deps: ['t2', 't3'] }, queuedDependency, archivedDependency] };
  await queueTasks(data, config, notice => notices.push(notice));
  assert.equal(notices.length, 1);
  assert.match(notices[0].snippet, /^Waiting for OPS-3 \(archived\) before pickup/);
});

test('ready tasks are queued by priority weight, then earliest due date, then creation time', async () => {
  const ready = (id, patch) => ({ ...task, id, key: `OPS-${id}`, deps: [], ...patch });
  const tasks = [
    ready(1, { priority: 'low', created: 1 }),
    ready(2, { priority: 'urgent', created: 5 }),
    ready(3, { priority: 'high', due: '2026-12-09', created: 2 }),
    ready(4, { priority: 'high', due: '2026-12-02', created: 4 }),
    ready(5, { priority: 'high', created: 0 }),
    ready(6, { priority: 'high', due: '2026-12-02', created: 3 }),
    ready(7, { priority: 'retired-level', created: 0 }),
    ready(8, { created: 6 }),
  ];
  const queue = await queueTasks({ projects: [project], tasks }, config, () => assert.fail('unexpected notice'));
  // Urgent first. Among the highs, the earliest due date wins, creation time settles equal dates, and no date goes last.
  // Low (weight 1) comes next. A priority missing from the scale and no priority both count as weight 0, in creation order.
  assert.deepEqual(
    queue.map(t => t.key),
    ['OPS-2', 'OPS-6', 'OPS-4', 'OPS-3', 'OPS-5', 'OPS-1', 'OPS-7', 'OPS-8'],
  );
});

test('the pickup order follows an edited priority scale', async () => {
  const tasks = [
    { ...task, id: 'a', key: 'OPS-10', priority: 'p1', created: 1 },
    { ...task, id: 'b', key: 'OPS-11', priority: 'p9', created: 2 },
  ];
  const priorities = [
    { id: 'p9', name: 'Fire', w: 9 },
    { id: 'p1', name: 'Someday', w: 1 },
    { id: 'none', name: 'No priority', w: 0 },
  ];
  const queue = await queueTasks({ priorities, projects: [project], tasks }, config, () => assert.fail('unexpected notice'));
  assert.deepEqual(
    queue.map(t => t.key),
    ['OPS-11', 'OPS-10'],
  );
});

test('ready tasks in a dependency cycle produce one Needs you notice while independent work queues', async () => {
  const a = { ...task, deps: ['t2'] };
  const b = { ...task, id: 't2', key: 'OPS-2', deps: ['t1'] };
  const c = { ...task, id: 't3', key: 'OPS-3' };
  const notices = [];

  for (const tasks of [
    [a, b, c],
    [b, c, a],
  ]) {
    notices.length = 0;
    assert.deepEqual(await queueTasks({ projects: [project], tasks }, config, notice => notices.push(notice)), [c]);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].type, 'needs');
    assert.equal(notices[0].task, 'OPS-1');
    assert.match(notices[0].snippet, /OPS-1 → OPS-2 → OPS-1/);
  }
});
