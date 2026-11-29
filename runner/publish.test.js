import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { markdownToHtml } from '../src/core/markdown.js';
import { createApp } from '../server/app.js';
import { runClaimTick, writeClaims } from './claims.js';
import { createPublishRouter, createPublishStages, publishRepos } from './publish.js';

const git = promisify(execFile);

async function fixture(t, workflowChange = false) {
  const dir = await mkdtemp(join(tmpdir(), 'gr8r-publish-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'source');
  const remote = join(dir, 'remote.git');
  const mirror = join(dir, 'repos', 'owner', 'project');
  await git('git', ['init', '-q', '-b', 'main', source]);
  const inSource = (...args) => git('git', ['-C', source, ...args]);
  const commit = message => inSource('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message, '--allow-empty');
  await commit('base');
  const base = (await inSource('rev-parse', 'HEAD')).stdout.trim();
  await git('git', ['clone', '-q', '--bare', source, remote]);
  if (workflowChange) {
    await mkdir(join(source, '.github'));
    await writeFile(join(source, '.github', 'README.md'), 'fixture configuration');
    await inSource('add', '.github');
    await commit('change GitHub configuration');
    await inSource('rm', '-r', '.github');
  }
  await commit('candidate');
  const candidate = (await inSource('rev-parse', 'HEAD')).stdout.trim();
  await mkdir(join(dir, 'repos', 'owner'), { recursive: true });
  await git('git', ['clone', '-q', '--mirror', source, mirror]);
  await git('git', ['-C', mirror, 'update-ref', 'refs/gr8r/review/run-1/0', candidate]);
  const config = { repo: 'owner/project', base: 'main', test: 'bun test' };
  const routing = { projectId: 'p1', repo: config.repo };
  const runId = 'run-1';
  const task = { id: 't1', key: 'GR-1', project: 'p1', title: 'Fix greeting', status: 'progress' };
  const claim = {
    runId,
    phase: 'approved',
    prepared: true,
    pending: null,
    pid: null,
    worktree: null,
    startedAt: 1,
    reviewRound: 0,
    routing,
    originalBase: base,
    implementation: {
      commit: candidate,
      report: {
        summary: 'Fixed greeting\r' + String.fromCharCode(96).repeat(3) + '\r[fixture](https://example.invalid/)',
        commands: [{ command: 'bun test', result: 'Passed' }],
        openQuestions: [],
      },
    },
    review: { commit: candidate, verdict: 'approve', notes: 'Looks good', tests: { passed: true, output: 'Greeting test passed' } },
  };
  return { dir, remote, mirror, config, routing, claim, task };
}

async function publishScenario(t, { stoppedAfterReport = false } = {}) {
  const { dir, remote, mirror, config, routing, claim, task } = await fixture(t);
  if (stoppedAfterReport) claim.implementation.stoppedAfterReport = true;
  const dataFile = join(dir, 'state.json');
  const members = [{ id: 'm1', name: 'Owner', role: 'Owner' }, ...['Runner', 'Codex', 'Claude'].map(name => ({ id: name, name, agent: true, role: 'Agent' }))];
  await writeFile(
    dataFile,
    JSON.stringify({
      rev: 1,
      state: {
        data: {
          me: 'm1',
          members,
          projects: [{ id: 'p1', key: 'GR', name: 'Fixture', status: 'active' }],
          tasks: [],
        },
        prefs: { weekStart: 1 },
      },
    }),
  );
  const server = createApp({ dataFile, distDir: dir });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const api = async (route, body, method = body ? 'POST' : 'GET', agent = 'Runner') => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + route, {
      method,
      headers: { 'content-type': 'application/json', 'x-gr8r-agent': agent },
      body: body && JSON.stringify(body),
    });
    assert.ok(response.ok, `${method} ${route}: ${response.status}`);
    return response.json();
  };
  const { task: live } = await api('/api/tasks', { title: task.title, status: 'progress', assignee: 'Codex' });
  const claimsFile = join(dir, 'claims.json');
  for (let round = 0; round <= 1; round++) await mkdir(join(dir, 'worktrees', 'run-1-' + round), { recursive: true });
  claim.reviewRound = 1;
  await git('git', ['-C', mirror, 'update-ref', 'refs/gr8r/review/run-1/1', claim.review.commit]);
  await writeClaims(claimsFile, { [live.id]: claim });
  let pr;
  let creates = 0;
  const fetchGitHub = async (url, options) => {
    assert.equal(new URL(url).pathname, '/repos/owner/project/pulls');
    assert.equal(options.headers.authorization, 'Bearer fixture-token');
    assert.equal(options.redirect, 'error');
    if (options.method === 'GET') return Response.json(pr ? [pr] : []);
    creates++;
    const request = JSON.parse(options.body);
    assert.equal(request.draft, true);
    assert.equal(request.base, 'main');
    assert.ok(request.head.startsWith('fix/' + live.key + '-'));
    const pushed = (await git('git', ['-C', remote, 'rev-parse', 'refs/heads/' + request.head])).stdout.trim();
    assert.equal(pushed, claim.review.commit);
    pr = {
      number: 1,
      html_url: 'https://github.com/owner/project/pull/1',
      state: 'open',
      draft: true,
      body: request.body,
      head: { sha: pushed, ref: request.head, repo: { full_name: config.repo } },
      base: { ref: 'main', repo: { full_name: config.repo } },
    };
    // Simulate GitHub creating the PR before its response was lost.
    throw new Error('lost GitHub response');
  };
  let lostAttachment = false;
  const stages = createPublishStages({
    dir,
    repo: config.repo,
    token: 'fixture-token',
    routeFor: () => ({ ...routing, config }),
    fetchGitHub,
    api: async (...args) => {
      const result = await api(...args);
      if (!lostAttachment && args[3] === 'Codex') {
        lostAttachment = true;
        throw new Error('lost Gr8r response');
      }
      return result;
    },
    async execGit(repo, args, env) {
      assert.equal(repo, mirror);
      assert.ok(!args.some(arg => arg === '--mirror' || arg === '--force'));
      if (env) assert.ok(!args.some(arg => arg.includes('fixture-token')));
      return (await git('git', ['-C', repo, ...args.map(arg => (arg === 'https://github.com/owner/project.git' ? remote : arg))], { env })).stdout;
    },
  });
  const tick = async () => {
    const { task: fresh } = await api('/api/tasks/' + live.key);
    return runClaimTick(claimsFile, { tasks: [fresh], stages, notify: notice => assert.fail(notice.snippet) });
  };
  assert.equal((await tick()).pending, 'published');
  assert.equal((await tick()).pending, 'published');
  assert.equal((await tick()).phase, 'published');
  assert.equal((await tick()).phase, 'done');
  assert.equal(creates, 1);
  for (let round = 0; round <= 1; round++) await assert.rejects(readFile(join(dir, 'worktrees', 'run-1-' + round)), { code: 'ENOENT' });
  const { comments } = await api('/api/tasks/' + live.key + '/comments');
  assert.deepEqual(comments.map(c => c.by).sort(), ['Claude', 'Codex', 'Runner', ...(stoppedAfterReport ? ['Runner'] : [])]);
  assert.equal(comments.filter(c => c.text === 'PR: ' + pr.html_url).length, 1);
  const stopNotes = comments.filter(c => c.by === 'Runner' && /did not exit after writing report\.json/.test(c.text));
  assert.equal(stopNotes.length, stoppedAfterReport ? 1 : 0);
  if (stoppedAfterReport) assert.match(stopNotes[0].text, /run-1/);
  assert.match(comments.find(c => c.by === 'Codex').text, /Fixed greeting/);
  assert.doesNotMatch(markdownToHtml(comments.find(c => c.by === 'Codex').text), /<a\b/);
  assert.match(comments.find(c => c.by === 'Claude').text, /Greeting test passed/);
  assert.equal((await api('/api/tasks/' + live.key)).task.status, 'review');
  const refs = await git('git', ['-C', remote, 'for-each-ref', '--format=%(refname)']);
  assert.deepEqual(refs.stdout.trim().split('\n').sort(), ['refs/heads/' + pr.head.ref, 'refs/heads/main'].sort());
  assert.equal(JSON.parse(await readFile(claimsFile, 'utf8'))[live.id].publication.url, pr.html_url);
}

test('publishes an approved commit once, retries attachment, and moves a real Gr8r task to Review', t => publishScenario(t));

test('a commit Codex left behind after Runner stopped it is published with a note from Runner', t => publishScenario(t, { stoppedAfterReport: true }));

test('unapproved, moved or mismatched claims fail before Git or GitHub runs', async t => {
  const { dir, config, routing, claim, task } = await fixture(t);
  const unexpected = () => assert.fail('publishing touched an external service');
  const stages = createPublishStages({
    dir,
    repo: config.repo,
    token: 'fixture-token',
    routeFor: () => ({ ...routing, config }),
    fetchGitHub: unexpected,
    api: unexpected,
    execGit: unexpected,
  });
  for (const rejected of [
    { ...claim, phase: 'reviewing' },
    { ...claim, review: { ...claim.review, verdict: 'request changes' } },
    { ...claim, review: { ...claim.review, tests: { passed: false } } },
    { ...claim, review: { ...claim.review, commit: 'a'.repeat(40) } },
    { ...claim, routing: { ...routing, projectId: 'moved' } },
  ]) {
    assert.ok((await stages.published.start(rejected, null, task)).runnerFailure);
  }
});

test('a different commit in the trusted review ref prevents publishing', async t => {
  const { dir, mirror, config, routing, claim, task } = await fixture(t);
  await git('git', ['-C', mirror, 'update-ref', 'refs/gr8r/review/run-1/0', claim.originalBase]);
  const stages = createPublishStages({
    dir,
    repo: config.repo,
    token: 'fixture-token',
    routeFor: () => ({ ...routing, config }),
    api: async () => ({ task }),
    fetchGitHub: () => assert.fail('GitHub called for an unverified commit'),
  });
  assert.match((await stages.published.start(claim, null, task)).runnerFailure, /trusted mirror differs/);
});

test('publishing refuses changes to .github even if a later commit removes them', async t => {
  const { dir, config, routing, claim, task } = await fixture(t, true);
  const stages = createPublishStages({
    dir,
    repo: config.repo,
    token: 'fixture-token',
    routeFor: () => ({ ...routing, config }),
    api: async () => ({ task }),
    fetchGitHub: () => assert.fail('GitHub called for a restricted change'),
  });
  assert.match((await stages.published.start(claim, null, task)).runnerFailure, /\.github/);
});

test('GR8R_RUNNER_GITHUB_REPO takes one or more allowlisted repositories, separated by commas', () => {
  const config = { GR8R: { repo: 'buluma/task_manager' }, OWA: { repo: 'buluma/openWA' }, RC: { repo: 'buluma/rollcall' } };
  assert.deepEqual(publishRepos('buluma/task_manager', config), ['buluma/task_manager']);
  assert.deepEqual(publishRepos(' buluma/task_manager, Buluma/OpenWA ,,buluma/openwa', config), ['buluma/task_manager', 'buluma/openwa']);
  assert.deepEqual(publishRepos(undefined, config), []);
  assert.throws(() => publishRepos('buluma/task_manager,not a repo', config), /not a repo/);
  assert.throws(() => publishRepos('buluma/task_manager,buluma/converge', config), /buluma\/converge.*allowlist/);
});

test('publishing is routed by the claim repository, and an allowlisted repository that is not published stops with its own reason', async () => {
  const calls = [];
  const create = ({ repo }) => ({
    published: { retryLimit: 3, start: async claim => (calls.push(['published', repo, claim.runId]), { publication: { repo } }) },
    done: { retryLimit: 3, start: async claim => (calls.push(['done', repo, claim.runId]), { worktree: null }) },
  });
  const stages = createPublishRouter({ repos: ['buluma/task_manager', 'buluma/openwa'], create });
  const claim = (repo, runId) => ({ runId, routing: { repo }, implementation: { commit: 'c'.repeat(40) } });
  assert.deepEqual(await stages.published.start(claim('buluma/openWA', 'run-1')), { publication: { repo: 'buluma/openwa' } });
  assert.deepEqual(await stages.published.start(claim('buluma/task_manager', 'run-2')), { publication: { repo: 'buluma/task_manager' } });
  await stages.done.start(claim('buluma/openWA', 'run-1'));
  assert.deepEqual(calls, [
    ['published', 'buluma/openwa', 'run-1'],
    ['published', 'buluma/task_manager', 'run-2'],
    ['done', 'buluma/openwa', 'run-1'],
  ]);
  const unpublished = await stages.published.start(claim('buluma/rollcall', 'run-3'));
  assert.match(unpublished.runnerFailure, /approved commit `c{40}`/);
  assert.match(unpublished.runnerFailure, /buluma\/rollcall/);
  assert.match(unpublished.runnerFailure, /GR8R_RUNNER_GITHUB_REPO/);
  assert.equal(stages.published.retryLimit, 3);
  assert.equal(stages.done.retryLimit, 3);
});
