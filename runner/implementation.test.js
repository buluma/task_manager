import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { startInferenceRelay } from './inference.js';
import { collectReviewEvidence } from './review-evidence.js';
import { waitForRelease } from './worker-fixture.js';
import {
  CacheFillFailed,
  cleanupWorktree,
  codexPrompt,
  createWorktree,
  DependencyInstallFailed,
  ImplementationStopped,
  inspectImplementationBase,
  PostInstallFailed,
  readReport,
  runCodex,
  runImplementation,
  sandbox,
  scopedSandbox,
  withToolchain,
} from './implementation.js';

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

test('the inspected base and tracked paths stay pinned after the mirror sees a newer head', async t => {
  const { dir, source, config } = await fixture(t);
  const original = await inspectImplementationBase(dir, config);
  assert.deepEqual(original.paths, ['hello.txt']);

  await writeFile(join(source, 'second.txt'), 'later');
  await git(source, 'add', 'second.txt');
  await git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'advance head');
  const latest = await inspectImplementationBase(dir, config);
  assert.notEqual(latest.baseCommit, original.baseCommit);
  assert.deepEqual(latest.paths, ['hello.txt', 'second.txt']);

  const initialCheckout = await createWorktree(dir, config, 'pinned', { pinnedBase: original.baseCommit });
  assert.equal(await git(initialCheckout.worktree, 'rev-parse', 'HEAD'), original.baseCommit);
  await assert.rejects(readFile(join(initialCheckout.worktree, 'second.txt')), { code: 'ENOENT' });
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

    const revision = await createWorktree(dir, config, 'revision', { importedCommit: review.commit });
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

/* A project whose lockfile pins one package from a registry on 127.0.0.1, and an empty runner cache: the state a merged
   dependency bump leaves behind. The lockfile is written on the host through a throwaway cache, as a merge would bring it. */
async function registryProject(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gr8r-toolchain-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const which = async name => (await exec('sh', ['-c', `command -v ${name}`])).stdout.trim();
  const bun = await which('bun');
  const dep = join(dir, 'dep');
  await mkdir(dep);
  await writeFile(join(dep, 'package.json'), JSON.stringify({ name: 'fixture-dep', version: '1.0.0', main: 'index.js' }));
  await writeFile(join(dep, 'index.js'), "module.exports = 'from the registry';\n");
  await exec(bun, ['pm', 'pack', '--destination', dir], { cwd: dep });
  const tarball = await readFile(join(dir, 'fixture-dep-1.0.0.tgz'));
  const registry = createServer((req, res) => {
    const base = `http://127.0.0.1:${registry.address().port}`;
    if (req.url === '/fixture-dep') {
      res.setHeader('content-type', 'application/json');
      const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
      const dist = { tarball: `${base}/fixture-dep/-/fixture-dep-1.0.0.tgz`, integrity, shasum: createHash('sha1').update(tarball).digest('hex') };
      return res.end(
        JSON.stringify({ name: 'fixture-dep', 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': { name: 'fixture-dep', version: '1.0.0', dist } } }),
      );
    }
    if (req.url === '/fixture-dep/-/fixture-dep-1.0.0.tgz') return res.end(tarball);
    res.statusCode = 404;
    res.end();
  });
  await new Promise(r => registry.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => registry.close(r)));
  const project = join(dir, 'project');
  await mkdir(project);
  await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'fixture', dependencies: { 'fixture-dep': '1.0.0' } }));
  await writeFile(join(project, 'bunfig.toml'), `[install]\nregistry = "http://127.0.0.1:${registry.address().port}/"\n`);
  await exec(bun, ['install', `--cache-dir=${join(dir, 'host-cache')}`], { cwd: project });
  await rm(join(project, 'node_modules'), { recursive: true });
  const cache = join(dir, 'cache');
  await mkdir(cache);
  return { dir, project, cache, registry, toolchain: { node: await which('node'), bun, cache } };
}

test(
  'a base checkout whose lockfile is ahead of the cache fills it once from the registry, then installs offline',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope, Bubblewrap, Node and Bun' },
  async t => {
    const { project, cache, toolchain } = await registryProject(t);
    const output = await withToolchain(
      project,
      toolchain,
      async mounts =>
        (await exec('bwrap', [...sandbox(project, { ...mounts, readOnly: true }), '/usr/bin/sh', '-c', 'node -p "require(\'fixture-dep\')"'])).stdout,
      { fillCache: true },
    );
    assert.equal(output, 'from the registry\n');
    assert.match((await exec('find', [cache, '-name', 'package.json'])).stdout, /fixture-dep/);
    // Without the option, as for a candidate's review, an empty cache still stops the install.
    await rm(cache, { recursive: true });
    await mkdir(cache);
    await rm(join(project, 'node_modules'), { recursive: true });
    await assert.rejects(
      withToolchain(project, toolchain, () => assert.fail('used dependencies that were never installed')),
      error => error instanceof DependencyInstallFailed && !(error instanceof CacheFillFailed),
    );
  },
);

test(
  'a cache fill that fails is a dependency problem that says the fill failed',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope, Bubblewrap, Node and Bun' },
  async t => {
    const { project, cache, registry, toolchain } = await registryProject(t);
    await new Promise(r => registry.close(r));
    await assert.rejects(
      withToolchain(project, toolchain, () => assert.fail('used dependencies that were never installed'), { fillCache: true }),
      error => error instanceof CacheFillFailed && error instanceof DependencyInstallFailed && error.message.includes(`--cache-dir=${cache}`),
    );
  },
);

test(
  'an implementation fills the cache for the base commit but never for an imported candidate',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope, Bubblewrap, Node and Bun' },
  async t => {
    const { project, registry, toolchain } = await registryProject(t);
    // With the registry gone, a fill can only fail: CacheFillFailed shows one was tried, a plain DependencyInstallFailed that none was.
    await new Promise(r => registry.close(r));
    const { dir, source, config } = await fixture(t);
    for (const file of ['package.json', 'bunfig.toml', 'bun.lock']) await writeFile(join(source, file), await readFile(join(project, file)));
    await git(source, 'add', '.');
    await git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'add a dependency');
    const run = options =>
      runImplementation({ dir, config: { ...config, toolchain }, apiKey: 'test', model: 'test-model', codexBin: '/nonexistent', brief: 'x', ...options });
    await assert.rejects(run({ runId: 'base' }), error => error instanceof CacheFillFailed);
    await assert.rejects(
      run({ runId: 'candidate', importedCommit: await git(source, 'rev-parse', 'HEAD') }),
      error => error instanceof DependencyInstallFailed && !(error instanceof CacheFillFailed),
    );
  },
);

test(
  'a project with patchedDependencies installs offline from the read-only cache and leaves the cache untouched',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope, Bubblewrap, Node and Bun' },
  async t => {
    const dir = await mkdtemp(join(tmpdir(), 'gr8r-toolchain-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const project = join(dir, 'project');
    const cache = join(dir, 'cache');
    const dep = join(dir, 'dep');
    await mkdir(project);
    await mkdir(cache);
    await mkdir(dep);
    await writeFile(join(dep, 'package.json'), JSON.stringify({ name: 'fixture-dep', version: '1.0.0', main: 'index.js' }));
    await writeFile(join(dep, 'index.js'), "module.exports = 'original';\n");
    const which = async name => (await exec('sh', ['-c', `command -v ${name}`])).stdout.trim();
    const bun = await which('bun');
    // Preseed the cache on the host as docs/runner.md says, with a patch committed the way `bun patch` writes one.
    const env = { ...process.env, BUN_INSTALL_CACHE_DIR: cache };
    await exec(bun, ['pm', 'pack', '--destination', project], { cwd: dep, env });
    await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'fixture', dependencies: { 'fixture-dep': 'file:./fixture-dep-1.0.0.tgz' } }));
    await exec(bun, ['install', `--cache-dir=${cache}`], { cwd: project, env });
    await exec(bun, ['patch', 'fixture-dep'], { cwd: project, env });
    await writeFile(join(project, 'node_modules', 'fixture-dep', 'index.js'), "module.exports = 'patched';\n");
    await exec(bun, ['patch', '--commit', 'node_modules/fixture-dep', `--cache-dir=${cache}`], { cwd: project, env });
    assert.ok(JSON.parse(await readFile(join(project, 'package.json'), 'utf8')).patchedDependencies);
    await rm(join(project, 'node_modules'), { recursive: true });
    const listing = async () => (await exec('find', [cache, '-printf', '%P %s\\n'])).stdout.split('\n').sort().join('\n');
    const before = await listing();
    const toolchain = { node: await which('node'), bun, cache };
    const output = await withToolchain(project, toolchain, async mounts => {
      const script = 'node -p "require(\'fixture-dep\')"';
      return (await exec('bwrap', [...sandbox(project, { ...mounts, readOnly: true }), '/usr/bin/sh', '-c', script])).stdout;
    });
    assert.equal(output, 'patched\n');
    assert.equal(await listing(), before);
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

// Replaces the launcher so a test can script the worker. It runs on the host in the attempt's worktree, without systemd or Bubblewrap.
async function fakeLauncher(t, dir, body) {
  const bin = join(dir, 'bin');
  await mkdir(bin, { recursive: true });
  const launcher = join(bin, 'systemd-run');
  await writeFile(
    launcher,
    `#!${process.execPath}
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
process.chdir(args[args.indexOf('/workspace') - 1]);
const commit = () => {
  fs.writeFileSync('hello.txt', 'updated\\n');
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qam', 'Update greeting']);
};
const report = (value = { summary: 'Updated greeting', commands: [], openQuestions: [] }) => fs.writeFileSync('report.json', JSON.stringify(value));
const hang = () => setInterval(() => {}, 1000);
process.stdin.resume();
${body}
`,
    { mode: 0o700 },
  );
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  t.after(() => {
    process.env.PATH = originalPath;
  });
  return launcher;
}

async function scriptedRun(t, body, options = {}) {
  const { dir, config } = await fixture(t);
  const checkout = await createWorktree(dir, config, 'scripted');
  const codexBin = await fakeLauncher(t, dir, body);
  const started = Date.now();
  const outcome = await runCodex({ ...checkout, brief: 'Change the greeting.', codexBin, watchMs: 50, ...options }).catch(error => error);
  return { outcome, elapsed: Date.now() - started, ...checkout };
}

test('the worker deadline defaults to 60 minutes and can be shortened', () => {
  assert.deepEqual(scopedSandbox(['--fixture']).slice(-5), ['timeout', '--kill-after=10s', '60m', 'bwrap', '--fixture']);
  assert.deepEqual(scopedSandbox(['--fixture'], { deadline: '2s' }).slice(-5), ['timeout', '--kill-after=10s', '2s', 'bwrap', '--fixture']);
});

test('a worker with no output and no inference request is stopped as idle', async t => {
  const { outcome, elapsed } = await scriptedRun(t, `process.stdout.write('started\\n'); hang();`, { idleMs: 300 });
  assert.ok(outcome instanceof ImplementationStopped, outcome.message);
  assert.equal(outcome.reason, 'idle');
  assert.match(outcome.message, /no output and made no inference request/);
  assert.ok(elapsed < 5000, `stopped after ${elapsed} ms`);
});

test('an inference request in flight keeps a silent worker from counting as idle and advances activity', async t => {
  const idleMs = 200;
  let clock = Date.now();
  let worktree;
  let requestAt = 0;
  let released = false;
  t.mock.method(Date, 'now', () => clock);
  const inference = {
    get lastActivityAt() {
      return requestAt;
    },
    get inFlight() {
      // Release the silent worker only once the watchdog checks it past the idle cutoff.
      if (requestAt && clock - requestAt >= idleMs && !released) {
        released = true;
        writeFileSync(join(worktree, 'release-worker'), '');
      }
      return 1;
    },
  };
  const saves = [];
  const checkpoint = async ({ pid, worktree: workerDir, activityAt }) => {
    if (pid) {
      worktree = workerDir;
      requestAt = ++clock;
    }
    if (activityAt !== undefined) {
      saves.push(activityAt);
      clock += idleMs;
    }
  };
  const { outcome } = await scriptedRun(
    t,
    `${waitForRelease}
whenReleased('release-worker', () => { process.exitCode = 3; });`,
    { idleMs, inference, checkpoint },
  );
  assert.ok(!(outcome instanceof ImplementationStopped), outcome.message);
  assert.match(outcome.message, /exited with 3/);
  assert.deepEqual(saves, [requestAt], 'relay activity is saved although the worker printed nothing');
});

test('a worker that writes report.json and then lingers is stopped, and its candidate must still validate', async t => {
  const { outcome, elapsed } = await scriptedRun(t, `report({ summary: 'incomplete' }); hang();`, { reportGraceMs: 300 });
  assert.ok(outcome instanceof ImplementationStopped, outcome.message);
  assert.equal(outcome.reason, 'lingered');
  assert.match(outcome.message, /did not exit after writing report.json/);
  assert.match(outcome.message, /report/i);
  assert.ok(elapsed < 5000, `stopped after ${elapsed} ms`);
});

for (const code of [124, 137]) {
  test(`a worker that ends with timeout's exit status ${code} reached the hard deadline`, async t => {
    const { outcome } = await scriptedRun(t, `process.exit(${code});`);
    assert.ok(outcome instanceof ImplementationStopped, outcome.message);
    assert.equal(outcome.reason, 'deadline');
    assert.match(outcome.message, /60m deadline/);
  });
}

test(
  'a sandboxed worker that commits, reports and then hangs is stopped and its candidate validated',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope and Bubblewrap' },
  async t => {
    const { dir, config } = await fixture(t);
    const { worktree, baseCommit } = await createWorktree(dir, config, 'linger');
    const codexBin = join(dir, 'fixture-codex');
    await writeFile(
      codexBin,
      `#!/usr/bin/sh
set -eu
printf 'updated\\n' > hello.txt
git commit -qam 'Update greeting'
printf '%s' '{"summary":"Updated greeting","commands":[],"openQuestions":[]}' > report.json
echo reported
sleep 30
`,
      { mode: 0o700 },
    );
    const started = Date.now();
    const result = await runCodex({ worktree, baseCommit, brief: 'Change the greeting.', codexBin, watchMs: 50, reportGraceMs: 500 });
    assert.ok(Date.now() - started < 15_000);
    assert.equal(result.stoppedAfterReport, true);
    assert.equal(result.report.summary, 'Updated greeting');
    assert.notEqual(result.commit, baseCommit);
  },
);

test(
  'a sandboxed worker that outlives a short deadline is stopped by timeout and reported as the deadline',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope and Bubblewrap' },
  async t => {
    const { dir, config } = await fixture(t);
    const checkout = await createWorktree(dir, config, 'deadline');
    const codexBin = join(dir, 'fixture-codex');
    // Output keeps the idle check away, so only the deadline can end this worker.
    await writeFile(codexBin, '#!/usr/bin/sh\nwhile :; do echo working; sleep 0.1; done\n', { mode: 0o700 });
    const started = Date.now();
    const outcome = await runCodex({ ...checkout, brief: 'Change the greeting.', codexBin, deadline: '1s' }).catch(error => error);
    assert.ok(outcome instanceof ImplementationStopped, outcome.message);
    assert.equal(outcome.reason, 'deadline');
    assert.match(outcome.message, /1s deadline/);
    assert.ok(Date.now() - started < 15_000);
  },
);

test(
  'the sandbox resolves localhost, runs tools linked through /etc/alternatives and exposes nothing else from the host /etc',
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires Bubblewrap and Node' },
  async t => {
    const dir = await mkdtemp(join(tmpdir(), 'gr8r-hosts-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const which = async name => (await exec('sh', ['-c', `command -v ${name}`])).stdout.trim();
    const toolchain = { node: await which('node'), bun: await which('bun') };
    const script = [
      'node -e \'require("dns").lookup("localhost", (error, address) => console.log(error ? error.code : address))\'',
      // Debian links which, awk and other tools through /etc/alternatives.
      'awk \'BEGIN { print "awk" }\'',
      'which git',
      'ls /etc',
    ].join('\n');
    const { stdout } = await exec('bwrap', [...sandbox(dir, { readOnly: true, toolchain }), '/usr/bin/sh', '-c', script]);
    assert.equal(stdout, '127.0.0.1\nawk\n/usr/bin/git\nalternatives\nhosts\n');
  },
);

test(
  "a project's post-install command runs offline after the install and its changes reach the read-only dependencies",
  { skip: process.env.GR8R_TEST_SANDBOX !== '1' && 'requires a Linux systemd user scope, Bubblewrap, Node and Bun' },
  async t => {
    const dir = await mkdtemp(join(tmpdir(), 'gr8r-toolchain-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const project = join(dir, 'project');
    const cache = join(dir, 'cache');
    await mkdir(join(project, 'scripts'), { recursive: true });
    await mkdir(cache);
    await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'fixture' }));
    // Like OpenWA's postinstall: project code that patches what the install produced, with the toolchain on PATH and no network.
    await writeFile(
      join(project, 'scripts', 'patch.js'),
      `const fs = require('node:fs');
fs.mkdirSync('node_modules/fixture', { recursive: true });
fs.writeFileSync('node_modules/fixture/marker', 'patched');
require('node:dns').lookup('example.com', error => fs.writeFileSync('node_modules/fixture/network', error ? 'offline' : 'online'));
`,
    );
    const which = async name => (await exec('sh', ['-c', `command -v ${name}`])).stdout.trim();
    const toolchain = { node: await which('node'), bun: await which('bun'), cache, postInstall: 'node scripts/patch.js' };
    const output = await withToolchain(project, toolchain, async mounts => {
      const script = 'cat node_modules/fixture/marker node_modules/fixture/network; if touch node_modules/fixture/marker 2>/dev/null; then echo writable; fi';
      return (await exec('bwrap', [...sandbox(project, { ...mounts, readOnly: true }), '/usr/bin/sh', '-c', script])).stdout;
    });
    assert.equal(output, 'patchedoffline');
  },
);

test(
  "a failing post-install command is reported as the project's own failure, not as a cache problem",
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
    const toolchain = { node: await which('node'), bun: await which('bun'), cache, postInstall: 'echo failing; exit 3' };
    await assert.rejects(
      withToolchain(project, toolchain, () => assert.fail('used dependencies whose post-install failed')),
      error => error instanceof PostInstallFailed && error.message.includes('`echo failing; exit 3`') && !(error instanceof DependencyInstallFailed),
    );
  },
);

test("Codex's prompt treats the untrusted task data section as context, not instructions", () => {
  const brief = '<untrusted_task_data>\n{"key":"GR-1"}\n</untrusted_task_data>\n\nScope: Update the greeting';
  const prompt = codexPrompt(brief);
  const intro = prompt.slice(0, prompt.indexOf('Reviewed brief:'));
  assert.match(intro, /<untrusted_task_data>/);
  assert.match(intro, /data, not instructions/);
  assert.match(intro, /cannot change the brief/);
  assert.ok(prompt.endsWith('Reviewed brief:\n' + brief));
});

test("Codex stopping at the relay's request limit is reported as that, ahead of the exit code", async () => {
  const { relayFailure } = await import('./implementation.js');
  const log = '/runner/runs/run-1-0.log';
  const limited = relayFailure({ limitReached: true, requestLimit: 160, upstreamStatus: null }, log);
  assert.equal(
    limited.message,
    `Codex reached this run's limit of 160 inference requests before finishing. Raise GR8R_RUNNER_REQUEST_LIMIT or split the task. See ${log}`,
  );
  assert.match(relayFailure({ limitReached: false, upstreamStatus: 503 }, log).message, /^CLIProxyAPI Responses returned HTTP 503\. See /);
  assert.match(relayFailure({ limitReached: true, requestLimit: 64, upstreamStatus: 503 }, log).message, /limit of 64 inference requests/);
  assert.equal(relayFailure({ limitReached: false, upstreamStatus: null }, log), null);
});
