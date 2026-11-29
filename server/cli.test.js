import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { localIso } from './tasks.js';

const BIN = fileURLToPath(new URL('../bin/gr8r.js', import.meta.url));
const NOW = new Date(2026, 9, 17, 12, 0, 0);

let dir, server, url;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr8r-'));
  const state = {
    data: {
      me: 'm1',
      members: [{ id: 'm1', name: 'Me' }],
      projects: [{ id: 'p1', key: 'GR', seq: 0, name: 'Tasks', status: 'active' }],
      tasks: [],
      activity: [],
      comments: [],
    },
    prefs: { weekStart: 1 },
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ rev: 1, state }));
  server = createApp({ dataFile: path.join(dir, 'state.json'), distDir: dir, now: () => NOW });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => {
  await new Promise(r => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

const run = (args, env = { GR8R_URL: url }, cwd) =>
  new Promise(resolve =>
    execFile(process.execPath, [BIN, ...args], { cwd, env: { PATH: process.env.PATH, GR8R_ENV_FILE: '', ...env } }, (err, stdout, stderr) =>
      resolve({ code: err?.code ?? 0, stdout, stderr }),
    ),
  );

test('add prints the new key; list, show and --json reflect it', async () => {
  const add = await run(['add', 'buy milk', '--priority', 'high', '--cycle', 'current', '--label', 'home', '--label', 'errand']);
  assert.equal(add.code, 0, add.stderr);
  assert.match(add.stdout, /GR-1/);
  const list = await run(['list']);
  assert.match(list.stdout, /GR-1\s+backlog\s+high\s+buy milk/);
  const json = JSON.parse((await run(['list', '--json'])).stdout);
  assert.deepEqual([json[0].key, json[0].cycle, json[0].labels], ['GR-1', '2026-10-12', ['home', 'errand']]);
  const show = await run(['show', 'gr-1']);
  assert.match(show.stdout, /buy milk/);
  assert.match(show.stdout, /home, errand/);
});

test('set, done and rm change the task; none clears a field', async () => {
  await run(['add', 'alpha', '--due', '2026-10-20']);
  assert.equal((await run(['set', 'GR-1', '--status', 'progress', '--due', 'none', '--title', 'Alpha'])).code, 0);
  let t = JSON.parse((await run(['show', 'GR-1', '--json'])).stdout);
  assert.deepEqual([t.status, t.due, t.title], ['progress', null, 'Alpha']);
  assert.equal((await run(['set', 'GR-1', '--priority', 'high'])).code, 0);
  assert.equal((await run(['set', 'GR-1', '--priority', 'none', '--label', 'none'])).code, 0);
  t = JSON.parse((await run(['show', 'GR-1', '--json'])).stdout);
  assert.deepEqual([t.priority, t.labels], ['none', []]);
  assert.equal((await run(['done', 'GR-1'])).code, 0);
  t = JSON.parse((await run(['show', 'GR-1', '--json'])).stdout);
  assert.equal(t.status, 'done');
  assert.equal((await run(['rm', 'GR-1'])).code, 0);
  assert.doesNotMatch((await run(['list'])).stdout, /GR-1/);
  assert.match((await run(['list', '--archived'])).stdout, /GR-1/);
});

test('list filters and projects command', async () => {
  await run(['add', 'one', '--status', 'todo']);
  await run(['add', 'two']);
  const out = (await run(['list', '--status', 'todo'])).stdout;
  assert.match(out, /one/);
  assert.doesNotMatch(out, /two/);
  assert.match((await run(['projects'])).stdout, /GR\s+Tasks/);
});

test('list --pr yes|no splits tasks by whether a comment links a PR', async () => {
  await run(['add', 'shipped']);
  await run(['add', 'not yet']);
  assert.equal((await run(['pr', 'link', 'GR-1', 'https://github.com/a/b/pull/3'])).code, 0);
  const yes = (await run(['list', '--pr', 'yes'])).stdout;
  assert.match(yes, /shipped/);
  assert.doesNotMatch(yes, /not yet/);
  const no = (await run(['list', '--pr', 'no'])).stdout;
  assert.match(no, /not yet/);
  assert.doesNotMatch(no, /shipped/);
  const bad = await run(['list', '--pr', 'maybe']);
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /pr must be yes or no/);
});

test('errors exit non-zero with a one-line message on stderr', async () => {
  const missing = await run(['show', 'GR-9']);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /^error: no task GR-9/);
  const invalid = await run(['add', 'x', '--status', 'wat']);
  assert.notEqual(invalid.code, 0);
  assert.match(invalid.stderr, /status must be one of/);
  assert.notEqual((await run(['add'])).code, 0);
  assert.notEqual((await run(['frobnicate'])).code, 0);
  assert.notEqual((await run(['list', '--bogus'])).code, 0);
});

test('an unreachable server explains how to point the CLI at it', async () => {
  const r = await run(['list'], { GR8R_URL: 'http://127.0.0.1:1' });
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /GR8R_URL/);
  // Node's fetch refuses port 1 outright; Bun dials it and is refused.
  assert.match(r.stderr, /\((bad port|ECONNREFUSED)\b/);
});

test('a server that never answers times out instead of hanging', async () => {
  const silent = http.createServer(() => {});
  await new Promise(r => silent.listen(0, '127.0.0.1', r));
  try {
    const r = await run(['list'], { GR8R_URL: `http://127.0.0.1:${silent.address().port}`, GR8R_TIMEOUT_MS: '200' });
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /did not answer within/);
  } finally {
    silent.closeAllConnections();
    await new Promise(r => silent.close(r));
  }
});

test('project add, set and rm manage projects; --archived lists the removed ones', async () => {
  const add = await run(['project', 'add', 'Website Launch', '--key', 'web', '--color', 'teal', '--desc', 'ship it']);
  assert.equal(add.code, 0, add.stderr);
  assert.match(add.stdout, /created WEB\s+Website Launch/);
  assert.match((await run(['projects'])).stdout, /WEB\s+Website Launch/);
  assert.equal((await run(['project', 'set', 'WEB', '--name', 'Site', '--status', 'active', '--due', '2026-12-01'])).code, 0);
  let p = JSON.parse((await run(['project', 'show', 'web', '--json'])).stdout);
  assert.deepEqual([p.name, p.status, p.due, p.color], ['Site', 'active', '2026-12-01', 'teal']);
  assert.equal((await run(['project', 'set', 'WEB', '--due', 'none'])).code, 0);
  p = JSON.parse((await run(['project', 'show', 'web', '--json'])).stdout);
  assert.equal(p.due, null);
  assert.equal((await run(['project', 'set', 'WEB', '--repo', 'https://github.com/buluma/site'])).code, 0);
  assert.match((await run(['project', 'show', 'web'])).stdout, /repo +buluma\/site/);
  assert.equal((await run(['project', 'set', 'WEB', '--repo', 'none'])).code, 0);
  assert.equal((await run(['project', 'set', 'WEB', '--workspace', 'work'])).code, 0);
  assert.match((await run(['project', 'show', 'web'])).stdout, /workspace +work/);
  assert.match((await run(['projects', '--workspace', 'work'])).stdout, /WEB/);
  assert.doesNotMatch((await run(['projects', '--workspace', 'personal'])).stdout, /WEB/);
  assert.equal(JSON.parse((await run(['project', 'show', 'web', '--json'])).stdout).repo, null);
  assert.equal((await run(['project', 'set', 'WEB', '--agent-pickup', 'true'])).code, 0);
  assert.equal(JSON.parse((await run(['project', 'show', 'WEB', '--json'])).stdout).agentPickup, true);
  assert.equal((await run(['project', 'set', 'WEB', '--agent-pickup', 'false'])).code, 0);
  assert.match((await run(['project', 'show', 'WEB'])).stdout, /agent pickup disabled/);
  assert.equal((await run(['project', 'rm', 'WEB'])).code, 0);
  assert.doesNotMatch((await run(['projects'])).stdout, /WEB/);
  assert.match((await run(['projects', '--archived'])).stdout, /WEB\s+Site\s+\[archived\]/);
  assert.equal((await run(['project', 'restore', 'WEB'])).code, 0);
  assert.match((await run(['projects'])).stdout, /WEB/);
  const bad = await run(['project', 'set', 'WEB', '--key', 'ZZ']);
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /key cannot be changed/);
  assert.notEqual((await run(['project', 'add'])).code, 0);
  assert.notEqual((await run(['project', 'frob', 'WEB'])).code, 0);
});

test('priority add, set and rm edit the scale, and tasks can use new levels', async () => {
  assert.match((await run(['priorities'])).stdout, /urgent\s+4\s+Urgent/);
  const add = await run(['priority', 'add', 'Blocker', '--weight', '5']);
  assert.equal(add.code, 0, add.stderr);
  assert.match(add.stdout, /created blocker\s+5\s+Blocker/);
  assert.match((await run(['priorities'])).stdout.split('\n')[0], /^blocker\s+5\s+Blocker/);
  assert.equal((await run(['add', 'x', '--priority', 'blocker'])).code, 0);
  assert.equal((await run(['priority', 'set', 'blocker', '--name', 'Showstopper', '--weight', '6'])).code, 0);
  assert.match((await run(['priorities'])).stdout, /blocker\s+6\s+Showstopper\s+1 task/);
  const rm = await run(['priority', 'rm', 'blocker', '--replace', 'high']);
  assert.equal(rm.code, 0, rm.stderr);
  assert.match(rm.stdout, /deleted blocker, moved 1 task to high/);
  assert.equal(JSON.parse((await run(['show', 'GR-1', '--json'])).stdout).priority, 'high');
  assert.notEqual((await run(['priority', 'add', 'No weight'])).code, 0);
  assert.notEqual((await run(['priority', 'rm', 'none'])).code, 0);
});

test('set --project moves a task to another project under a new key', async () => {
  await run(['project', 'add', 'Website', '--key', 'WEB']);
  await run(['add', 'wander']);
  const r = await run(['set', 'GR-1', '--project', 'web']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /updated WEB-1/);
  assert.match((await run(['show', 'GR-1'])).stderr, /no task GR-1/);
});

test('show prints each description paragraph and line on its own line', async () => {
  await run(['add', 'notes', '--desc', 'line one\nline two\n\nsecond paragraph']);
  const out = (await run(['show', 'GR-1'])).stdout;
  assert.match(out, /line one\nline two\n+second paragraph/);
});

test('rm --purge removes an archived task for good; project rm --purge does the same for a project', async () => {
  await run(['add', 'doomed']);
  const early = await run(['rm', 'GR-1', '--purge']);
  assert.notEqual(early.code, 0);
  assert.match(early.stderr, /archive/i);
  assert.equal((await run(['rm', 'GR-1'])).code, 0);
  const back = await run(['restore', 'GR-1']);
  assert.equal(back.code, 0, back.stderr);
  assert.match(back.stdout, /restored GR-1/);
  assert.equal((await run(['rm', 'GR-1'])).code, 0);
  const gone = await run(['rm', 'GR-1', '--purge']);
  assert.equal(gone.code, 0, gone.stderr);
  assert.match(gone.stdout, /deleted GR-1/);
  assert.match((await run(['show', 'GR-1'])).stderr, /no task GR-1/);

  await run(['project', 'add', 'Doomed', '--key', 'DM']);
  await run(['add', 'inside', '--project', 'DM']);
  assert.equal((await run(['project', 'rm', 'DM'])).code, 0);
  const p = await run(['project', 'rm', 'DM', '--purge']);
  assert.equal(p.code, 0, p.stderr);
  assert.match(p.stdout, /deleted DM.*1 task/);
  assert.doesNotMatch((await run(['projects', '--archived'])).stdout, /DM/);
});

test("--completed sets a done task's completion date and none clears it", async () => {
  await run(['add', 'old news', '--status', 'done', '--completed', '2026-07-12']);
  let t = JSON.parse((await run(['show', 'GR-1', '--json'])).stdout);
  assert.equal(t.completedAt, new Date(2026, 6, 12, 12, 0, 0).getTime());
  assert.equal((await run(['set', 'GR-1', '--completed', 'none'])).code, 0);
  t = JSON.parse((await run(['show', 'GR-1', '--json'])).stdout);
  assert.equal(t.completedAt, null);
});

test('pr link records a GitHub PR as a comment, once, and rejects anything else', async () => {
  await run(['add', 'ship it']);
  const pr = 'https://github.com/buluma/task_manager/pull/12';
  const first = await run(['pr', 'link', 'gr-1', pr]);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /linked GR-1/);
  const again = await run(['pr', 'link', 'GR-1', pr]);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /already linked/);
  const comments = JSON.parse((await run(['comments', 'GR-1', '--json'])).stdout);
  assert.deepEqual(
    comments.map(c => c.text),
    [`PR: ${pr}`],
  );
  assert.notEqual((await run(['pr', 'link', 'GR-1', 'https://example.com/pull/1'])).code, 0);
  assert.notEqual((await run(['pr', 'link', 'GR-1'])).code, 0);
  assert.notEqual((await run(['pr', 'nope', 'GR-1', pr])).code, 0);
  assert.match((await run(['pr', 'link', 'GR-9', pr])).stderr, /no task GR-9/);
});

test('agent add registers an agent, agent list shows it, and --as attributes a write to it', async () => {
  const add = await run(['agent', 'add', 'Claude']);
  assert.equal(add.code, 0, add.stderr);
  assert.match(add.stdout, /added agent Claude\s+agent-claude/);
  assert.match((await run(['agent', 'list'])).stdout, /agent-claude\s+Claude/);
  assert.notEqual((await run(['agent', 'add', 'Claude'])).code, 0);
  await run(['add', 'ship it']);
  assert.equal((await run(['comment', 'GR-1', 'done by a bot', '--as', 'claude'])).code, 0);
  assert.equal((await run(['comment', 'GR-1', 'done by me'])).code, 0);
  const by = JSON.parse((await run(['comments', 'GR-1', '--json'])).stdout).map(c => c.by);
  assert.deepEqual(by, ['agent-claude', 'm1']);
  const ghost = await run(['comment', 'GR-1', 'x', '--as', 'ghost']);
  assert.notEqual(ghost.code, 0);
  assert.match(ghost.stderr, /unknown agent/);
  assert.notEqual((await run(['agent', 'nope'])).code, 0);
});

test('notify raises an Inbox item as an agent; inbox lists it and read/unread mark it', async () => {
  await run(['agent', 'add', 'Claude']);
  await run(['add', 'ship it']);
  const n = await run(['notify', 'needs your call', '--task', 'gr-1', '--snippet', 'two options', '--as', 'Claude']);
  assert.equal(n.code, 0, n.stderr);
  assert.match(n.stdout, /notified/);
  await run(['comment', 'GR-1', 'tests pass', '--as', 'Claude']);
  const list = await run(['inbox']);
  assert.match(list.stdout, /Claude\s+commented on\s+GR-1\s+tests pass/);
  assert.match(list.stdout, /Claude\s+needs your call\s+GR-1\s+two options/);
  const items = JSON.parse((await run(['inbox', '--json'])).stdout);
  assert.equal(items.length, 2);
  assert.equal((await run(['inbox', 'read', items[0].id])).code, 0);
  assert.equal(JSON.parse((await run(['inbox', '--unread', '--json'])).stdout).length, 1);
  assert.equal((await run(['inbox', 'unread', items[0].id])).code, 0);
  assert.equal(JSON.parse((await run(['inbox', '--unread', '--json'])).stdout).length, 2);
  assert.notEqual((await run(['notify'])).code, 0);
  assert.notEqual((await run(['notify', 'x', '--type', 'wat'])).code, 0);
  assert.notEqual((await run(['inbox', 'read'])).code, 0);
  assert.notEqual((await run(['inbox', 'read', 'nope'])).code, 0);
});

test('comment adds, comments lists, comment edit fixes, comment rm deletes', async () => {
  await run(['add', 'host']);
  const add = await run(['comment', 'GR-1', 'looks', 'good', '--at', '2026-07-12']);
  assert.equal(add.code, 0, add.stderr);
  assert.match(add.stdout, /commented on GR-1/);
  await run(['comment', 'GR-1', 'ship it']);
  const list = await run(['comments', 'GR-1']);
  assert.match(list.stdout, /2026-07-12 00:00 +\w+\nlooks good/);
  assert.match(list.stdout, /ship it/);
  const id = JSON.parse((await run(['comments', 'GR-1', '--json'])).stdout)[0].id;
  const edit = await run(['comment', 'edit', 'GR-1', id, 'looks', 'great']);
  assert.equal(edit.code, 0, edit.stderr);
  assert.match(edit.stdout, new RegExp(`edited comment ${id}`));
  assert.match((await run(['comments', 'GR-1'])).stdout, /2026-07-12 00:00 +\w+ +\(edited\)\nlooks great/);
  assert.doesNotMatch((await run(['comments', 'GR-1'])).stdout, /edited\)\nship it/);
  assert.notEqual((await run(['comment', 'edit', 'GR-1', id])).code, 0);
  assert.equal((await run(['comment', 'rm', 'GR-1', id])).code, 0);
  assert.doesNotMatch((await run(['comments', 'GR-1'])).stdout, /looks great/);
  assert.notEqual((await run(['comment', 'GR-1'])).code, 0);
  assert.match((await run(['comments', 'GR-9'])).stderr, /no task GR-9/);
});

test('--recur sets the repeat and completing a due task prints the next one', async () => {
  await run(['add', 'standup', '--due', '2026-10-19', '--recur', 'Weekly']);
  const done = await run(['done', 'GR-1']);
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /next GR-2.*2026-10-26/);
  assert.equal((await run(['set', 'GR-2', '--recur', 'none'])).code, 0);
  assert.equal(JSON.parse((await run(['show', 'GR-2', '--json'])).stdout).recur, null);
});

test('--markdown renders the description, and show prints headings and lists on their own lines', async () => {
  await run(['add', 'notes', '--markdown', '--desc', '## Plan\n\n* first\n* second **bold**\n\nclosing line']);
  const raw = JSON.parse((await run(['show', 'GR-1', '--json'])).stdout).desc;
  assert.match(raw, /<h4>Plan<\/h4><ul><li>first<\/li>/);
  const out = (await run(['show', 'GR-1'])).stdout;
  assert.match(out, /Plan\n+• first\n• second bold\n+closing line/);
});

test('subtask add, done, reopen, rm and dep add, deps, dep rm work from the shell', async () => {
  await run(['add', 'parent']);
  await run(['add', 'blocker']);
  const add = await run(['subtask', 'add', 'GR-1', 'write', 'tests']);
  assert.equal(add.code, 0, add.stderr);
  const id = JSON.parse((await run(['show', 'GR-1', '--json'])).stdout).subtasks[0].id;
  assert.match((await run(['show', 'GR-1'])).stdout, /\[ \] write tests/);
  assert.equal((await run(['subtask', 'done', 'GR-1', id])).code, 0);
  assert.match((await run(['show', 'GR-1'])).stdout, /\[x\] write tests/);
  assert.equal((await run(['subtask', 'reopen', 'GR-1', id])).code, 0);
  assert.equal((await run(['subtask', 'rm', 'GR-1', id])).code, 0);
  assert.doesNotMatch((await run(['show', 'GR-1'])).stdout, /write tests/);

  assert.equal((await run(['dep', 'add', 'GR-1', 'GR-2'])).code, 0);
  assert.match((await run(['deps', 'GR-1'])).stdout, /waits for\n\s+GR-2\s+backlog\s+blocker/);
  assert.match((await run(['deps', 'GR-2'])).stdout, /blocks\n\s+GR-1\s+backlog\s+parent/);
  assert.deepEqual(
    JSON.parse((await run(['deps', 'GR-1', '--json'])).stdout).map(d => d.key),
    ['GR-2'],
    '--json still prints the dependency list',
  );
  const self = await run(['dep', 'add', 'GR-1', 'GR-1']);
  assert.notEqual(self.code, 0);
  assert.equal((await run(['dep', 'rm', 'GR-1', 'GR-2'])).code, 0);
  assert.match((await run(['deps', 'GR-1'])).stdout, /no dependencies/);
  assert.notEqual((await run(['subtask', 'add', 'GR-1'])).code, 0);
  assert.notEqual((await run(['subtask', 'frob', 'GR-1'])).code, 0);
});

test('member, team and milestone commands manage people and dates from the shell', async () => {
  const added = await run(['member', 'add', 'grace.hopper@navy.mil', '--role', 'Admin']);
  assert.equal(added.code, 0, added.stderr);
  assert.match(added.stdout, /added m\S+\s+Admin\s+Grace Hopper {2}<grace.hopper@navy.mil>/);
  assert.match((await run(['members'])).stdout, /Grace Hopper/);

  const team = await run(['team', 'add', 'Ops', '--color', 'green', '--member', 'm1']);
  assert.equal(team.code, 0, team.stderr);
  assert.match((await run(['teams'])).stdout, /Ops/);
  const set = await run(['member', 'set', 'grace.hopper@navy.mil', '--team', 'Ops', '--title', 'Admiral']);
  assert.equal(set.code, 0, set.stderr);
  assert.match(set.stdout, /\[tm\S+\]/);
  assert.equal((await run(['team', 'rm', 'Ops'])).code, 0);
  assert.equal((await run(['member', 'rm', 'grace.hopper@navy.mil'])).code, 0);
  assert.notEqual((await run(['member', 'rm', 'm1'])).code, 0);

  const ms = await run(['milestone', 'add', 'GR', 'Beta', 'launch', '--date', '2026-11-01']);
  assert.equal(ms.code, 0, ms.stderr);
  assert.match((await run(['milestones', 'GR'])).stdout, /2026-11-01 {2}Beta launch/);
  assert.match((await run(['milestone', 'set', 'GR', 'Beta', 'launch', '--date', '2026-11-08'])).stdout, /2026-11-08/);
  assert.equal((await run(['milestone', 'rm', 'GR', 'Beta', 'launch'])).code, 0);
  assert.match((await run(['milestones', 'GR'])).stdout, /no milestones/);
});

test('labels, label add, set and rm manage the workspace labels from the shell', async () => {
  const added = await run(['label', 'add', 'Tech', 'debt', '--color', 'amber']);
  assert.equal(added.code, 0, added.stderr);
  assert.match(added.stdout, /added Tech debt {2}amber/);
  assert.match((await run(['labels'])).stdout, /Tech debt\s+amber\s+Tech debt {2}\(0 tasks\)/);
  assert.match((await run(['label', 'set', 'Tech debt', '--name', 'Debt', '--color', 'rose'])).stdout, /updated Tech debt {2}rose {2}Debt/);
  await run(['add', 'tidy', '--label', 'Tech debt']);
  assert.match((await run(['label', 'rm', 'tech debt'])).stdout, /removed the label from 1 task/);
  assert.notEqual((await run(['label', 'add', 'x', '--color', 'plaid'])).code, 0);
});

test('--assignee sets a task to a member by id or name, none unassigns, and show prints it', async () => {
  assert.equal((await run(['agent', 'add', 'Claude'])).code, 0);
  assert.equal((await run(['add', 'alpha', '--assignee', 'claude'])).code, 0);
  assert.match((await run(['show', 'GR-1'])).stdout, /assignee {2}agent-claude/);
  assert.equal((await run(['set', 'GR-1', '--assignee', 'm1'])).code, 0);
  assert.equal(JSON.parse((await run(['show', 'GR-1', '--json'])).stdout).assignee, 'm1');
  assert.equal((await run(['set', 'GR-1', '--assignee', 'none'])).code, 0);
  assert.equal(JSON.parse((await run(['show', 'GR-1', '--json'])).stdout).assignee, null);
  assert.match((await run(['show', 'GR-1'])).stdout, /assignee {2}-/);
  const bad = await run(['set', 'GR-1', '--assignee', 'ghost']);
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /assignee/);
});

test('show prints the start date above the due date, and - when unset', async () => {
  await run(['add', 'alpha', '--start', '2026-10-19', '--due', '2026-10-21']);
  assert.match((await run(['show', 'GR-1'])).stdout, /start {5}2026-10-19\ndue {7}2026-10-21/);
  await run(['add', 'beta', '--start', 'none', '--due', 'none']);
  assert.match((await run(['show', 'GR-2'])).stdout, /start {5}-\ndue {7}-/);
});

test('attach uploads an image and comments it on the task; file get downloads it again', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const shot = path.join(dir, 'screen [1].png');
  fs.writeFileSync(shot, png);
  await run(['add', 'ship it']);
  await run(['agent', 'add', 'Claude']);
  const attach = await run(['attach', 'gr-1', shot, 'the', 'broken', 'header', '--as', 'Claude']);
  assert.equal(attach.code, 0, attach.stderr);
  assert.match(attach.stdout, /attached screen \[1\]\.png to GR-1/);
  const [comment] = JSON.parse((await run(['comments', 'GR-1', '--json'])).stdout);
  const url = comment.text.match(/\((\/files\/[0-9a-f]{64}\.png)\)$/)?.[1];
  assert.ok(url, comment.text);
  assert.equal(comment.text, `the broken header\n\n![screen 1.png](${url})`);
  assert.equal(comment.by, 'agent-claude');
  assert.equal((await run(['attach', 'GR-1', shot])).code, 0, 'no caption is fine');

  const out = path.join(dir, 'out.png');
  const get = await run(['file', 'get', url, '-o', out]);
  assert.equal(get.code, 0, get.stderr);
  assert.match(get.stdout, new RegExp(`saved ${out}`));
  assert.deepEqual(fs.readFileSync(out), png);
  const again = await run(['file', 'get', url, '-o', out]);
  assert.notEqual(again.code, 0, 'an existing file is never overwritten');
  assert.match(again.stderr, /already exists/);
  const name = url.slice('/files/'.length);
  const full = await run(['file', 'get', `${url.replace('/files', 'https://elsewhere.example/files')}`], undefined, dir);
  assert.equal(full.code, 0, full.stderr);
  assert.deepEqual(fs.readFileSync(path.join(dir, name)), png, 'a full URL is fetched from this server, into the current directory');
});

test('attach and file get refuse what they cannot handle', async () => {
  await run(['add', 'ship it']);
  const txt = path.join(dir, 'notes.txt');
  fs.writeFileSync(txt, 'hello');
  const png = path.join(dir, 'a.png');
  fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  assert.match((await run(['attach', 'GR-1', txt])).stderr, /png, jpeg, gif or webp/);
  assert.match((await run(['attach', 'GR-1', path.join(dir, 'missing.png')])).stderr, /cannot read/);
  assert.match((await run(['attach', 'GR-9', png])).stderr, /no task GR-9/);
  assert.equal(fs.existsSync(path.join(dir, 'files')), false, 'nothing is uploaded for a task that does not exist');
  fs.writeFileSync(path.join(dir, 'fake.png'), 'not an image');
  assert.match((await run(['attach', 'GR-1', path.join(dir, 'fake.png')])).stderr, /png, jpeg, gif or webp/);
  assert.notEqual((await run(['attach', 'GR-1'])).code, 0);
  assert.match((await run(['file', 'get', 'https://example.com/a.png'])).stderr, /not a gr8r file/);
  assert.match((await run(['file', 'get', `/files/${'0'.repeat(64)}.png`, '-o', path.join(dir, 'x.png')])).stderr, /no such file/);
  assert.equal(fs.existsSync(path.join(dir, 'x.png')), false);
  assert.notEqual((await run(['file', 'nope'])).code, 0);
});

test('file prune lists unreferenced images and only deletes them with --apply', async () => {
  const files = path.join(dir, 'files');
  fs.mkdirSync(files);
  const orphan = `${'a'.repeat(64)}.png`;
  const kept = `${'b'.repeat(64)}.png`;
  const old = new Date(NOW - 8 * 86400e3);
  for (const n of [orphan, kept]) {
    fs.writeFileSync(path.join(files, n), 'x'.repeat(2048));
    fs.utimesSync(path.join(files, n), old, old);
  }
  await run(['add', 'ship it']);
  await run(['comment', 'GR-1', `![b](/files/${kept})`]);
  const dry = await run(['file', 'prune']);
  assert.equal(dry.code, 0, dry.stderr);
  assert.match(dry.stdout, new RegExp(`${orphan}  2 KB  last written ${localIso(old)}`));
  assert.match(dry.stdout, /1 unreferenced image \(2 KB\); run with --apply to delete/);
  assert.doesNotMatch(dry.stdout, new RegExp(kept));
  assert.ok(fs.existsSync(path.join(files, orphan)), 'a dry run deletes nothing');
  const json = JSON.parse((await run(['file', 'prune', '--json'])).stdout);
  assert.deepEqual(
    json.map(f => f.name),
    [orphan],
  );
  const apply = await run(['file', 'prune', '--apply']);
  assert.equal(apply.code, 0, apply.stderr);
  assert.match(apply.stdout, /deleted 1 unreferenced image \(2 KB\)/);
  assert.deepEqual(fs.readdirSync(files), [kept]);
  assert.match((await run(['file', 'prune'])).stdout, /no unreferenced images/);
  assert.notEqual((await run(['file', 'prune', 'x'])).code, 0);
});

test('list --moved lists the tasks moved to closed.json, with the usual filters', async () => {
  await new Promise(r => server.close(r));
  const moved = {
    id: 't9',
    key: 'GR-9',
    project: 'p1',
    title: 'shipped long ago',
    status: 'done',
    priority: 'none',
    labels: [],
    subtasks: [],
    deps: [],
    closedAt: 1,
  };
  fs.writeFileSync(path.join(dir, 'closed.json'), JSON.stringify({ tasks: [moved], comments: [] }));
  server = createApp({ dataFile: path.join(dir, 'state.json'), distDir: dir, now: () => NOW });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
  assert.doesNotMatch((await run(['list'])).stdout, /GR-9/);
  assert.match((await run(['list', '--moved'])).stdout, /GR-9\s.*shipped long ago/);
  assert.match((await run(['list', '--moved', '--status', 'cancelled'])).stdout, /no tasks/);
  assert.match((await run(['show', 'GR-9'])).stdout, /shipped long ago/);
});

test('runner status, pause and resume', async () => {
  assert.equal((await run(['runner'])).stdout.trim(), 'running');
  const paused = await run(['runner', 'pause']);
  assert.equal(paused.code, 0, paused.stderr);
  assert.equal(paused.stdout.trim(), `pausing  (paused ${NOW.toISOString()} by m1)`);
  assert.equal(JSON.parse((await run(['runner', 'status', '--json'])).stdout).paused, true);
  assert.match((await run(['runner', 'resume'])).stdout, /^running {2}\(resumed /);
  const bad = await run(['runner', 'stop']);
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /runner needs: status \| pause \| resume/);
});
