import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { startInferenceRelay } from './inference.js';
import { collectReviewEvidence } from './review-evidence.js';
import { cleanupWorktree, createWorktree, DependencyInstallFailed, readReport, runCodex, sandbox, scopedSandbox, withToolchain } from './implementation.js';

const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec('git', args, { cwd })).stdout.trim();

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gr8r-implementation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'source');
  await mkdir(source);
  await git(source, 'init', '-q', '-b', 'main');
  await writeFile(join(source, 'hello.txt'), 'hello\n');
  await git(source, 'add', 'hello.txt');
  await git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial');
  return { dir, source, config: { repo: 'owner/project', clone: source, base: 'main' } };
}

test('each checkout has independent Git metadata and its own worktree', async t => {
  const { dir, source, config } = await fixture(t);
  const first = await createWorktree(dir, config, 'first');
  const second = await createWorktree(dir, config, 'second');
  const initial = await git(source, 'rev-parse', 'HEAD');
  assert.equal(await git(first.worktree, 'rev-parse', 'HEAD'), initial);
  assert.equal(await git(second.worktree, 'rev-parse', 'HEAD'), initial);
  const firstGit = await git(first.worktree, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const secondGit = await git(second.worktree, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  assert.notEqual(firstGit, secondGit);
  assert.ok(firstGit.startsWith(first.worktree + '/'));
  assert.ok(secondGit.startsWith(second.worktree + '/'));
  await assert.rejects(createWorktree(dir, config, 'first'), /exists/);
  await assert.rejects(createWorktree(dir, { ...config, repo: '../project' }, 'escape'), /repository/);
  const restricted = join(first.worktree, 'restricted');
  await mkdir(restricted);
  await writeFile(join(restricted, 'fixture'), 'remove me');
  await chmod(restricted, 0);
  const outside = join(dir, 'outside');
  await mkdir(outside, { mode: 0o500 });
  await symlink(outside, join(first.worktree, 'outside-link'));
  await cleanupWorktree(dir, 'first');
  assert.equal((await stat(outside)).mode & 0o777, 0o500);
  await assert.rejects(readFile(join(first.worktree, 'hello.txt')), { code: 'ENOENT' });
  assert.equal(await git(second.worktree, 'rev-parse', 'HEAD'), initial);
});

test('a tracked .env is rejected before the checkout is used by the worker', async t => {
  const { dir, source, config } = await fixture(t);
  await writeFile(join(source, '.env'), 'fixture-only');
  await git(source, 'add', '-f', '.env');
  await git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'add env');
  await assert.rejects(createWorktree(dir, config, 'first'), /\.env/);
});

test('report reader checks its shape, size and symlinks', async t => {
  const { dir } = await fixture(t);
  const file = join(dir, 'report.json');
  const expected = { summary: 'Changed greeting', commands: [{ command: 'cat hello.txt', result: 'pass' }], openQuestions: [] };
  await writeFile(file, JSON.stringify(expected));
  assert.deepEqual(await readReport(dir), expected);
  await writeFile(file, JSON.stringify({ ...expected, commands: ['pass'] }));
  await assert.rejects(readReport(dir), /shape/);
  await writeFile(file, 'x'.repeat(65_537));
  await assert.rejects(readReport(dir), /size/);
  await rm(file);
  await symlink(join(dir, 'source', 'hello.txt'), file);
  await assert.rejects(readReport(dir), { code: 'ELOOP' });
});

test(
  'the implementation command commits and reports from the isolated worktree',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope and Bubblewrap' },
  async t => {
    const { dir, config } = await fixture(t);
    const { worktree, baseCommit } = await createWorktree(dir, config, 'smoke');
    const fixtureCodex = join(dir, 'fixture-codex');
    await writeFile(join(dir, 'codex-code-mode-host'), 'fixture helper');
    const outside = join(dir, 'protected');
    await writeFile(outside, 'host-only');
    await writeFile(
      fixtureCodex,
      `#!/usr/bin/sh
set -eu
test ! -r "${outside}"
test ! -e "${process.env.HOME}/.gr8r"
test ! -e "${process.env.HOME}/.ssh"
test ! -e "${process.env.HOME}/.codex"
test ! -e .env
test "$(cat /runner/codex-code-mode-host)" = 'fixture helper'
test -z "\${GR8R_TOKEN+x}"
test -z "\${OPENAI_API_KEY+x}"
if (printf overwrite > "${outside}") 2>/dev/null; then exit 17; fi
if (printf overwrite > /usr/bin/gr8r-runner-smoke) 2>/dev/null; then exit 18; fi
grep -Fxq 'Change the greeting.'
for arg do
  case "$arg" in model_providers.gr8r.base_url=*) endpoint=$(printf '%s' "$arg" | cut -d= -f2-);; esac
done
test -z "\${GR8R_RUNNER_CLIPROXYAPI_API_KEY+x}"
endpoint=$(printf '%s' "$endpoint" | tr -d '"')
test "$(curl -fsS --max-time 3 --json '{"model":"fixture-model","input":"hello"}' "$endpoint/responses")" = 'fixture inference'
printf 'updated\\n' > hello.txt
git add hello.txt
git commit -qm 'Update greeting'
printf '%s\n' 'fixture stdout'
printf '%s\n' 'fixture stderr' >&2
# Bun's child pipes can be nonblocking. Make the large fixture write wait for the reader.
python3 -c 'import os, sys; os.set_blocking(1, True); sys.stdout.buffer.write(b"x" * 1200000)'
printf '%s' '{"summary":"Updated greeting","commands":[{"command":"git commit","result":"passed"}],"openQuestions":[]}' > report.json
`,
    );
    await chmod(fixtureCodex, 0o700);
    const relay = await startInferenceRelay({
      apiKey: 'fixture-key',
      model: 'fixture-model',
      fetchUpstream: async (_url, options) => {
        assert.equal(options.headers['x-api-key'], 'fixture-key');
        assert.equal(JSON.parse(options.body).input, 'hello');
        return new Response('fixture inference');
      },
    });
    t.after(relay.close);
    const result = await runCodex({
      worktree,
      baseCommit,
      brief: 'Change the greeting.\n',
      codexBin: fixtureCodex,
      relay: { socket: relay.socket, model: 'fixture-model' },
    });
    assert.equal(result.report.summary, 'Updated greeting');
    assert.notEqual(result.commit, baseCommit);
    assert.equal(await readFile(outside, 'utf8'), 'host-only');
    const logfile = join(dir, 'runs', 'smoke.log');
    const log = await readFile(logfile, 'utf8');
    assert.match(log, /fixture stdout/);
    assert.match(log, /fixture stderr/);
    assert.match(log, /truncated/);
    assert.equal((await stat(logfile)).mode & 0o777, 0o600);
    assert.ok((await stat(logfile)).size <= 1024 * 1024);
  },
);

for (const [name, command, message] of [
  ['uncommitted changes', 'printf dirty > hello.txt', /uncommitted changes/],
  ['a committed report', 'git add report.json && git commit -qm report', /report.json must remain outside/],
  [
    'a report committed then removed',
    'git add report.json && git commit -qm report && git rm report.json && git commit -qm remove && git show HEAD~1:report.json > report.json',
    /report.json must remain outside/,
  ],
]) {
  test(`implementation rejects ${name}`, { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope and Bubblewrap' }, async t => {
    const { dir, config } = await fixture(t);
    const checkout = await createWorktree(dir, config, 'reject');
    const codexBin = join(dir, 'fixture-codex');
    await writeFile(
      codexBin,
      `#!/usr/bin/sh
set -eu
cat >/dev/null
printf updated > hello.txt
git add hello.txt
git commit -qm update
printf '%s' '{"summary":"Changed greeting","commands":[],"openQuestions":[]}' > report.json
${command}
`,
      { mode: 0o700 },
    );
    await assert.rejects(runCodex({ ...checkout, brief: 'Change the greeting.', codexBin }), message);
  });
}

test(
  'review imports the exact commit and tests it in a clean read-only sandbox',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope and Bubblewrap' },
  async t => {
    const { dir, config } = await fixture(t);
    const initial = await createWorktree(dir, config, 'first-attempt');
    const codexBin = join(dir, 'fixture-codex');
    await writeFile(
      codexBin,
      `#!/usr/bin/sh
set -eu
cat >/dev/null
printf 'updated\\n' > hello.txt
git add hello.txt
git commit -qm update
printf '%s' '{"summary":"Changed greeting","commands":[],"openQuestions":[]}' > report.json
`,
      { mode: 0o700 },
    );
    const proposal = await runCodex({ ...initial, brief: 'Change the greeting.', codexBin });
    // Deliberately contaminate Codex's checkout after validation. None of this belongs in review.
    await writeFile(join(initial.worktree, 'hello.txt'), 'uncommitted\n');
    await writeFile(join(initial.worktree, 'private.txt'), 'not committed\n');
    const review = await collectReviewEvidence({
      ...proposal,
      dir,
      runId: 'fixture',
      round: 0,
      config: {
        ...config,
        test: [
          'test ! -e report.json && test ! -e private.txt && grep -Fx updated hello.txt && ! (touch forbidden) 2>/dev/null',
          "python3 -c 'import os, sys; os.set_blocking(1, True); sys.stdout.write(chr(120) * 100000)'",
          'echo tail-marker',
        ].join(' && '),
      },
    });
    assert.equal(review.commit, proposal.commit);
    assert.equal(review.tests.passed, true);
    assert.match(review.tests.output, /^updated/);
    assert.match(review.tests.output, /output truncated/);
    assert.match(review.tests.output, /tail-marker$/m);
    assert.ok(review.tests.output.length < 66_000);
    assert.match(review.diff, /^\+updated$/m);
    assert.doesNotMatch(review.diff, /uncommitted|private.txt/);
    await assert.rejects(collectReviewEvidence({ ...proposal, commit: 'a'.repeat(40), dir, runId: 'fixture', round: 1, config }), /differs/);

    const revision = await createWorktree(dir, config, 'revision', review.commit);
    assert.equal(revision.baseCommit, review.commit);
    assert.equal(await readFile(join(revision.worktree, 'hello.txt'), 'utf8'), 'updated\n');
  },
);

test(
  'an offline install with an empty cache fails as a dependency problem that names the cache',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope, Bubblewrap, Node and Bun' },
  async t => {
    const dir = await mkdtemp(join(tmpdir(), 'gr8r-toolchain-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const project = join(dir, 'project');
    const cache = join(dir, 'cache');
    await mkdir(project);
    await mkdir(cache);
    await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'fixture', dependencies: { 'left-pad': '1.3.0' } }));
    const which = async name => (await exec('sh', ['-c', `command -v ${name}`])).stdout.trim();
    const toolchain = { node: await which('node'), bun: await which('bun'), cache };
    await assert.rejects(
      withToolchain(project, toolchain, () => assert.fail('used dependencies that were never installed')),
      error => error instanceof DependencyInstallFailed && error.message.includes(`--cache-dir=${cache}`),
    );
  },
);

test(
  'installed dependencies stay read-only but Vite can write its config bundle under node_modules/.vite-temp',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope, Bubblewrap, Node and Bun' },
  async t => {
    const dir = await mkdtemp(join(tmpdir(), 'gr8r-toolchain-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const project = join(dir, 'project');
    const cache = join(dir, 'cache');
    await mkdir(project);
    await mkdir(cache);
    await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'fixture' }));
    const which = async name => (await exec('sh', ['-c', `command -v ${name}`])).stdout.trim();
    const toolchain = { node: await which('node'), bun: await which('bun'), cache };
    // Vite bundles vite.config.js into node_modules/.vite-temp and only falls back elsewhere on EACCES.
    const script = [
      'set -eu',
      'mkdir -p /workspace/node_modules/.vite-temp',
      'echo bundled > /workspace/node_modules/.vite-temp/vite.config.js.mjs',
      'cat /workspace/node_modules/.vite-temp/vite.config.js.mjs',
      'if touch /workspace/node_modules/tampered 2>/dev/null; then echo writable; fi',
    ].join('\n');
    const output = await withToolchain(project, toolchain, async mounts => {
      const { stdout } = await exec('systemd-run', scopedSandbox([...sandbox(project, mounts), '/usr/bin/sh', '-c', script]));
      return stdout;
    });
    assert.equal(output, 'bundled\n');
  },
);
