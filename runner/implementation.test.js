import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { startInferenceRelay } from './inference.js';
import { cleanupWorktree, createWorktree, readReport, runCodex } from './implementation.js';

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
  await cleanupWorktree(dir, 'first');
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
  },
);
