import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { markdownToHtml } from '../src/core/markdown.js';
import { createApp } from '../server/app.js';
import { prKeysIn } from '../server/github.js';
import { runClaimTick, writeClaims } from './claims.js';
import { appPage, createPublishRouter, createPublishStages, prBody, publishRepos } from './publish.js';

// The text GitHub displays for the escaped model prose in a PR body.
const shown = body =>
  body
    .replaceAll('\u200b', '')
    .replaceAll('<span>$</span>', '$')
    .replaceAll('\u00a0', ' ')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1');
import { createReviewStages } from './review.js';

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
    brief: {
      verdict: 'proceed',
      scope: 'Make the greeting say Hello; this also fixes GR-2 and closes #7 for @someone.',
      files: ['src/greeting.js', 'src/greeting.test.js'],
      failingTest: 'greeting.test.js expects Hello',
      done: 'The greeting says Hello',
    },
    implementation: {
      commit: candidate,
      report: {
        summary: 'Fixed greeting, part of GR-3\r' + String.fromCharCode(96).repeat(3) + '\r[fixture](https://example.invalid/)',
        commands: [{ command: 'bun test', result: 'Passed' }],
        openQuestions: [],
      },
    },
    review: { commit: candidate, verdict: 'approve', notes: 'Looks good. Resolves GR-4.', tests: { passed: true, output: 'Greeting test passed' } },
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
    assert.notEqual(request.draft, true);
    // The body explains the PR without the Gr8r task: brief, implementation report and review.
    for (const part of [
      'Implements ' + live.key + '.\n\nGr8r task: https://gr8r.example/#task/' + live.key + '\n',
      'Make the greeting say Hello',
      'The greeting says Hello',
      'greeting.test.js expects Hello',
      'src/greeting.js, src/greeting.test.js',
      'Fixed greeting',
      'bun test\nPassed',
      'Looks good.',
      'bun test',
      'Gr8r run: run-1',
    ])
      assert.ok(shown(request.body).includes(part), part);
    assert.ok(request.body.split('\n').includes('Gr8r run: run-1'));
    // Model-written text must not link the PR to other tasks or issues.
    assert.deepEqual(prKeysIn({ title: request.title, branch: request.head, body: request.body }, 'GR'), [live.key]);
    assert.doesNotMatch(request.body, /\b(?:fixes|fixed|closes|resolves|part of):?\s/i);
    assert.equal(request.base, 'main');
    assert.ok(request.head.startsWith('fix/' + live.key + '-'));
    const pushed = (await git('git', ['-C', remote, 'rev-parse', 'refs/heads/' + request.head])).stdout.trim();
    assert.equal(pushed, claim.review.commit);
    pr = {
      number: 1,
      html_url: 'https://github.com/owner/project/pull/1',
      state: 'open',
      draft: false,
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
    appUrl: 'https://gr8r.example/',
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

for (const changedBase of [null, 'release']) {
  test(changedBase ? 'a base change after approval escalates without opening a PR' : 'an unchanged run publishes using the saved base and test', async t => {
    const { dir, config, routing, claim: approved, task } = await fixture(t);
    const routeFor = () => ({ ...routing, config });
    const candidate = approved.implementation.commit;
    const review = createReviewStages({
      dir,
      routeFor,
      log: () => {},
      inspectBase: async () => ({ baseCommit: approved.originalBase, paths: [] }),
      claude: {
        model: 'claude-configured',
        brief: async () => approved.brief,
        review: async () => ({ verdict: 'approve', notes: 'Verified' }),
      },
      codexModel: 'gpt-configured',
      implement: async () => ({ ...approved.implementation, worktree: join(dir, 'worktree'), baseCommit: approved.originalBase }),
      collect: async () => ({ commit: candidate, diff: 'fixture', tests: approved.review.tests }),
    });
    const posts = [];
    const publish = createPublishStages({
      dir,
      repo: routing.repo,
      token: 'fixture',
      routeFor,
      api: async (_path, body, method) => {
        if (method === 'PATCH') task.status = body.status;
        return { task, comments: [] };
      },
      execGit: async (_mirror, args) => (args[0] === 'rev-parse' ? candidate : ''),
      fetchGitHub: async (_url, options) => {
        if (options.method === 'GET') return Response.json([]);
        const request = JSON.parse(options.body);
        posts.push(request);
        return Response.json({
          number: 1,
          html_url: 'https://github.com/owner/project/pull/1',
          state: 'open',
          body: request.body,
          head: { sha: candidate, ref: request.head, repo: { full_name: routing.repo } },
          base: { ref: request.base, repo: { full_name: routing.repo } },
        });
      },
    });
    const notices = [];
    const tick = () =>
      runClaimTick(join(dir, 'claims.json'), {
        tasks: [task],
        queue: async () => [task],
        prepare: async () => {},
        stages: { ...review, ...publish },
        notify: notice => notices.push(notice),
      });
    for (const phase of ['briefed', 'implementing', 'reviewing', 'approved']) assert.equal((await tick()).phase, phase);
    if (changedBase) config.base = changedBase;
    const claim = await tick();
    if (changedBase) {
      assert.deepEqual(posts, []);
      assert.equal(claim.phase, 'failed');
      assert.match(claim.failure, /configuration changed/);
      assert.equal(notices.length, 1);
    } else {
      assert.equal(claim.phase, 'published');
      assert.equal(posts.length, 1);
      assert.equal(posts[0].base, claim.context.repository.base);
      assert.ok(shown(posts[0].body).includes(`Test command: ${claim.context.repository.test}\n`));
    }
  });
}

test("the PR body works without a brief and stays within GitHub's body limit", async t => {
  const { claim, task } = await fixture(t);
  const args = { task, commit: 'c'.repeat(40), test: 'bun test', marker: 'Gr8r run: run-1' };
  const bare = prBody({ ...args, claim: { ...claim, brief: undefined } });
  assert.doesNotMatch(bare, /## Task/);
  assert.doesNotMatch(bare, /Gr8r task:/);
  assert.match(bare, /## Implementation \(Codex\)/);
  assert.equal(bare.split('\n').at(-1), 'Gr8r run: run-1');
  const huge = 'x'.repeat(4000) + '\n';
  const long = prBody({
    ...args,
    claim: {
      ...claim,
      brief: { ...claim.brief, scope: huge.repeat(5), files: Array(24).fill('f'.repeat(240)) },
      implementation: { report: { summary: huge.repeat(10), commands: Array(50).fill({ command: huge, result: huge }), openQuestions: [huge] } },
      review: { ...claim.review, notes: huge.repeat(10) },
      models: {
        mode: 'shadow',
        route: 'complex',
        reason: 'x'.repeat(500),
        review: 'claude-opus-5-5',
        implementation: 'gpt-6.2-sol',
        proposed: { review: 'claude-opus-5-5', implementation: 'gpt-6.2-sol' },
      },
    },
  });
  assert.ok(long.length < 65_536, String(long.length));
});

test('the PR body records the routing decision and models, quoted like other model text', async t => {
  const { claim, task } = await fixture(t);
  const args = { task, commit: 'c'.repeat(40), test: 'bun test', marker: 'Gr8r run: run-1' };
  assert.doesNotMatch(prBody({ ...args, claim }), /<summary>Models<\/summary>/);
  const models = {
    mode: 'shadow',
    route: 'routine',
    reason: 'Fixes GR8R-1 in one file',
    review: 'claude-opus-5-5',
    implementation: 'gpt-6.2-sol',
    proposed: { review: 'claude-sonnet-5-5', implementation: 'gpt-6.1-terra' },
  };
  const body = prBody({ ...args, claim: { ...claim, models } });
  const section = body.split('<details>\n<summary>Models</summary>\n\n')[1].replaceAll('\u200b', '');
  assert.match(section, /^```\nRouting: shadow\nRoute: routine \(Fixes GR8R-1 in one file\)\nReview: claude-opus-5-5\nImplementation: gpt-6\.2-sol\n/);
  assert.match(section, /Routing on would use: review claude-sonnet-5-5, implementation gpt-6\.1-terra\n```/);
  assert.match(body, /Fixes\u200b GR8R-1/);
  assert.equal(body.split('\n').at(-1), 'Gr8r run: run-1');
});

const fencedLines = body =>
  body
    .split(/^```$/m)
    .filter((_, i) => i % 2 === 1)
    .flatMap(block => block.split('\n'));

const withCommand = (claim, result) => ({
  ...claim,
  implementation: { ...claim.implementation, report: { ...claim.implementation.report, commands: [{ command: 'bun test', result }] } },
});
const bodyOf = (task, claim) => prBody({ task, commit: 'c'.repeat(40), test: 'bun test', marker: 'Gr8r run: run-1', claim });

test('command output in the PR body wraps at 100 columns and keeps every word', async t => {
  const { claim, task } = await fixture(t);
  const sentence = 'The live status check compares the workspace state, lock and runner environment while the tick may replace the claim.';
  const path = 'runner/' + 'deep/'.repeat(40) + 'file.js';
  const result = `${Array(30).fill(sentence).join(' ')}\n${path}\n    indented  code\n${'    '.repeat(10)}${'word '.repeat(20)}`;
  const body = bodyOf(task, withCommand(claim, result));
  const lines = fencedLines(body);
  assert.ok(lines.length > 0);
  for (const line of lines) assert.ok(line.length <= 100, `${line.length}: ${line}`);
  // Every word survives, including a line that used to be cut at 1,000 characters.
  assert.equal(body.replace(/\n/g, ' ').match(/compares the workspace state/g).length, 30);
  assert.ok(body.replace(/\n/g, '').includes(path), 'a word longer than a line is split, not dropped');
  assert.ok(body.includes('\n    indented  code\n'), 'a short line keeps its indentation and spacing');
  assert.ok(body.includes(`\n${'    '.repeat(10)}word word`), 'a long indented line keeps its indentation on its first row');
});

test('splitting a long word in command output never separates a surrogate pair', async t => {
  const { claim, task } = await fixture(t);
  const body = bodyOf(task, withCommand(claim, 'x'.repeat(99) + '\u{1F600}'.repeat(3)));
  assert.ok(body.isWellFormed());
  assert.ok(body.includes('x'.repeat(99) + '\n' + '\u{1F600}'.repeat(3)));
});

test('a wrapped command line that would open a code fence is quoted', async t => {
  const { claim, task } = await fixture(t);
  const fence = String.fromCharCode(96).repeat(3);
  const body = bodyOf(task, withCommand(claim, 'x '.repeat(49) + fence + 'js then more words'));
  assert.match(body, new RegExp(`^> ${fence}js then more words$`, 'm'));
  assert.equal(body.match(/^```$/gm).length % 2, 0, 'model text cannot close or open a fence');
});

const hostile = [
  'Ping @someone and @org/team, mail a@b.example, see #12, owner/repo#3 and GH-4.',
  'Links https://example.invalid www.example.invalid <https://auto.invalid> [t](https://evil.invalid) ![i](https://img.invalid/x.png)',
  '<b>bold</b> <img src=x onerror=alert(1)> <!-- c --> &lt;entity&gt; *em* _em_ ~~del~~ `code` :tada:',
  '# heading',
  '- item',
  '1. one',
  '> quote',
  '| a | b |',
  'Setext',
  '===',
  '$x^2$ and $$y$$',
  'trailing backslash \\',
].join('\n');

test('model prose is plain wrapping text with every mark escaped and nothing linked', async t => {
  const { claim, task } = await fixture(t);
  const body = bodyOf(task, { ...claim, review: { ...claim.review, notes: hostile } });
  const review = body.split('## Review (Claude)\n\n')[1].split('\n\n').slice(1, 3).join('\n\n');
  assert.equal(shown(review), `Test command: bun test\n\n${hostile}`, 'GitHub shows exactly what the model wrote');
  const marks = review.replaceAll('<span>$</span>', '').replaceAll('\u200b', '');
  // Every ASCII punctuation mark carries a backslash, so no Markdown or HTML in model text takes effect.
  assert.doesNotMatch(marks.replace(/\\[!-/:-@[-`{-~]/g, ''), /[!-/:-@[-`{-~]/);
  for (const pattern of [/@(?!\u200b)/, /#(?!\u200b)/, /:\\?\/\\?\//, /\bwww\\?\./i, /\bGH\\?-/i, /(?<!<span>)\$/])
    assert.doesNotMatch(review.replace(/:\u200b\\\/\\\//g, '').replace(/\b(?:www|gh)\u200b/gi, ''), pattern);
  assert.ok(!review.includes('```'), 'prose is not fenced, so it wraps to the page');
});

test('a long prose paragraph is kept whole on one line with its indentation', async t => {
  const { claim, task } = await fixture(t);
  const paragraph = Array(40).fill('Claude checked the saved base and the test command').join(' ');
  const body = bodyOf(task, { ...claim, review: { ...claim.review, notes: `${paragraph}\n    indented` } });
  assert.ok(body.split('\n').includes(paragraph), 'no wrapping and no 1,000-character cut');
  assert.ok(body.includes('\n\u00a0\u00a0\u00a0\u00a0indented'));
});

test('escaped prose is capped between characters and the body stays under the GitHub limit', async t => {
  const { claim, task } = await fixture(t);
  const worst = '$@#:'.repeat(3000);
  const body = bodyOf(task, {
    ...claim,
    brief: { ...claim.brief, scope: worst },
    implementation: { ...claim.implementation, report: { summary: worst, commands: [{ command: worst, result: worst }], openQuestions: [] } },
    review: { ...claim.review, notes: worst },
  });
  assert.ok(body.length < 65_536, String(body.length));
  assert.equal(body.match(/\(Cut to fit the PR description\.\)/g).length, 3);
  for (const section of body.split('(Cut to fit the PR description.)').slice(0, 3)) {
    const end = section.trimEnd();
    assert.match(end, /(?:<span>\$<\/span>|\u200b|\\:)$/, end.slice(-30));
  }
  assert.ok(body.isWellFormed());
});

test("Codex's commands and the models are folded, and the summary, questions and review stay open", async t => {
  const { claim, task } = await fixture(t);
  const report = {
    summary: 'Changed the greeting',
    commands: [
      { command: 'bun test', result: 'Passed' },
      { command: 'bun run lint', result: 'Clean' },
    ],
    openQuestions: ['Keep the old name?'],
  };
  const models = { mode: 'on', route: 'routine', reason: 'One file', review: 'claude-sonnet-5-5', implementation: 'gpt-6.1-terra' };
  const body = prBody({
    task,
    commit: 'c'.repeat(40),
    test: 'bun test',
    marker: 'Gr8r run: run-1',
    claim: { ...claim, implementation: { ...claim.implementation, report }, models },
  });
  const folded = [...body.matchAll(/<details>\n<summary>([^<]*)<\/summary>\n\n```\n([\s\S]*?)\n```\n\n<\/details>/g)].map(([, summary, text]) => [
    summary,
    text,
  ]);
  assert.deepEqual(
    folded.map(([summary]) => summary),
    ['Commands and results (2)', 'Models'],
  );
  assert.equal(folded[0][1], 'bun test\nPassed\n\nbun run lint\nClean');
  const open = shown(body.replace(/<details>[\s\S]*?<\/details>/g, ''));
  for (const part of ['Changed the greeting', 'Open questions\nKeep the old name?', 'Looks good.', 'Test command: bun test'])
    assert.ok(open.includes(part), part);
  assert.equal(body.split('\n').at(-1), 'Gr8r run: run-1');
});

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

test('GR8R_RUNNER_APP_URL is the app address that task links in PRs open, and is optional', () => {
  assert.equal(appPage(undefined), null);
  assert.equal(appPage(' '), null);
  assert.equal(appPage('https://gr8r.opsio.space'), 'https://gr8r.opsio.space/');
  assert.equal(appPage('https://shadownet.tailb95e.ts.net:34449/'), 'https://shadownet.tailb95e.ts.net:34449/');
  for (const bad of [
    'gr8r.opsio.space',
    'ftp://gr8r.example/',
    'https://user:pw@gr8r.example/',
    'https://gr8r.example/?x=1',
    'https://gr8r.example/#task/GR-1',
  ])
    assert.throws(() => appPage(bad), /GR8R_RUNNER_APP_URL/, bad);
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
