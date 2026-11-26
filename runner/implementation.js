import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { repoName } from '../src/core/projects.js';
import { startInferenceRelay } from './inference.js';

const exec = promisify(execFile);
const MAX_REPORT = 64 * 1024;
const bridge = fileURLToPath(new URL('./inference-bridge.js', import.meta.url));

// The mirror is runner-owned. A standalone Git working tree keeps its writable index, refs and objects
// inside the run's bind mount. A linked checkout would need write access to the shared mirror to commit.
function worktreePath(dir, runId) {
  if (typeof runId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(runId)) throw new Error('Invalid implementation run ID');
  return resolve(dir, 'worktrees', runId);
}

export async function cleanupWorktree(dir, runId) {
  await rm(worktreePath(dir, runId), { recursive: true, force: true });
}

export async function createWorktree(dir, config, runId) {
  if (typeof config.repo !== 'string' || !repoName(config.repo) || repoName(config.repo) !== config.repo) throw new Error('Invalid implementation repository');
  const [owner, name] = config.repo.toLowerCase().split('/');
  dir = resolve(dir);
  const mirrors = join(dir, 'repos', owner);
  const mirror = join(mirrors, name);
  const runs = join(dir, 'worktrees');
  const worktree = worktreePath(dir, runId);
  const base = `refs/heads/${config.base}`;
  const git = async (...args) => {
    try {
      return (await exec('git', args, { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 120_000 })).stdout;
    } catch {
      throw new Error(`Git could not prepare the implementation checkout (${args[0]})`);
    }
  };
  await git('check-ref-format', base);
  await mkdir(mirrors, { recursive: true, mode: 0o700 });
  await mkdir(runs, { recursive: true, mode: 0o700 });
  await mkdir(worktree, { mode: 0o700 });
  const existing = await lstat(mirror).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) {
    if (!existing.isDirectory() || (await git('-C', mirror, 'remote', 'get-url', 'origin')).trimEnd() !== config.clone)
      throw new Error('Implementation mirror origin differs from the allowlist');
    await git('-C', mirror, 'remote', 'update', '--prune', 'origin');
  } else {
    await git('clone', '--mirror', '--', config.clone, mirror);
  }
  const baseCommit = (await git('-C', mirror, 'rev-parse', '--verify', '--end-of-options', `${base}^{commit}`)).trim();
  const files = await git('-C', mirror, 'ls-tree', '-rz', '--name-only', baseCommit);
  if (files.split('\0').some(file => file.split('/').includes('.env'))) throw new Error('The repository tracks a .env file');
  await git('clone', '--no-local', '--no-checkout', '--single-branch', '--branch', config.base, '--', mirror, worktree);
  await git('-C', worktree, 'remote', 'remove', 'origin');
  await git('-C', worktree, 'checkout', '--detach', baseCommit);
  return { worktree, baseCommit };
}

export async function readReport(worktree) {
  const file = await open(join(worktree, 'report.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let contents;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_REPORT) throw new Error('Invalid implementation report size or file type');
    contents = await file.readFile('utf8');
  } finally {
    await file.close();
  }
  let report;
  try {
    report = JSON.parse(contents);
  } catch {
    throw new Error('Implementation report must contain valid JSON');
  }
  const nonempty = value => typeof value === 'string' && value.trim().length > 0;
  if (
    !report ||
    !nonempty(report.summary) ||
    !Array.isArray(report.commands) ||
    !report.commands.every(entry => entry && nonempty(entry.command) && nonempty(entry.result)) ||
    !Array.isArray(report.openQuestions) ||
    !report.openQuestions.every(nonempty)
  )
    throw new Error('Invalid implementation report shape');
  return { summary: report.summary, commands: report.commands.map(({ command, result }) => ({ command, result })), openQuestions: report.openQuestions };
}

function sandbox(worktree, { codexBin, codeModeHost, relay, readOnly = false } = {}) {
  return [
    '--unshare-all',
    '--unshare-user',
    '--disable-userns',
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    '--ro-bind',
    '/usr/bin',
    '/usr/bin',
    '--ro-bind',
    '/usr/lib',
    '/usr/lib',
    '--ro-bind',
    '/usr/share',
    '/usr/share',
    '--symlink',
    'usr/bin',
    '/bin',
    '--symlink',
    'usr/lib',
    '/lib',
    '--proc',
    '/proc',
    '--remount-ro',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--tmpfs',
    '/run',
    '--dir',
    '/run/gr8r-home',
    '--setenv',
    'HOME',
    '/run/gr8r-home',
    '--setenv',
    'PATH',
    '/usr/bin:/bin',
    '--setenv',
    'GIT_CONFIG_NOSYSTEM',
    '1',
    '--setenv',
    'GIT_AUTHOR_NAME',
    'Codex',
    '--setenv',
    'GIT_AUTHOR_EMAIL',
    'codex@localhost',
    '--setenv',
    'GIT_COMMITTER_NAME',
    'Codex',
    '--setenv',
    'GIT_COMMITTER_EMAIL',
    'codex@localhost',
    readOnly ? '--ro-bind' : '--bind',
    worktree,
    '/workspace',
    '--chdir',
    '/workspace',
    ...(codexBin ? ['--ro-bind', codexBin, '/runner/codex'] : []),
    ...(codeModeHost ? ['--ro-bind', codeModeHost, '/runner/codex-code-mode-host'] : []),
    ...(relay ? ['--ro-bind', relay.socket, '/runner/inference.sock', '--ro-bind', bridge, '/runner/bridge.mjs'] : []),
    '--',
  ];
}

async function verifyCommit(worktree, baseCommit) {
  if (!/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(baseCommit)) throw new Error('Invalid implementation base commit');
  const args = sandbox(worktree, { readOnly: true });
  const { stdout } = await exec('bwrap', [...args, '/usr/bin/git', 'rev-parse', '--verify', 'HEAD^{commit}'], { timeout: 10_000 });
  const commit = stdout.trim();
  if (commit === baseCommit) throw new Error('Implementation did not produce a commit');
  try {
    await exec('bwrap', [...args, '/usr/bin/git', 'merge-base', '--is-ancestor', baseCommit, commit], { timeout: 10_000 });
  } catch {
    throw new Error('Implementation commit does not descend from the selected base');
  }
  return commit;
}

export async function runCodex({ worktree, baseCommit, brief, codexBin, relay, checkpoint = async () => {} }) {
  if (typeof brief !== 'string' || !brief.trim()) throw new Error('Implementation brief is required');
  if (typeof codexBin !== 'string' || !isAbsolute(codexBin)) throw new Error('An absolute path to the native Codex binary is required');
  if (typeof worktree !== 'string' || !isAbsolute(worktree)) throw new Error('An absolute path to the implementation worktree is required');
  const binary = await realpath(codexBin);
  // Recent Codex releases look for this tool host next to the main executable.
  const codeModeHost = await realpath(join(dirname(binary), 'codex-code-mode-host')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  try {
    await lstat(join(worktree, 'report.json'));
    throw new Error('Implementation worktree already contains report.json');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const command = relay
    ? ['/usr/bin/node', '/runner/bridge.mjs', relay.model]
    : ['/runner/codex', 'exec', '--ignore-user-config', '--ephemeral', '--dangerously-bypass-approvals-and-sandbox', '-'];
  const child = spawn(
    'systemd-run',
    [
      '--user',
      '--scope',
      '--quiet',
      '--property=MemoryMax=4G',
      '--',
      'timeout',
      '--kill-after=10s',
      '60m',
      'bwrap',
      ...sandbox(worktree, { codexBin: binary, codeModeHost, relay }),
      ...command,
    ],
    { stdio: ['pipe', 'ignore', 'ignore'] },
  );
  const completion = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  // Observe spawn errors while waiting for the durable checkpoint.
  completion.catch(() => {});
  child.stdin.on('error', () => {}); // An early worker exit is reported through its exit status.
  try {
    if (child.pid) await checkpoint({ pid: child.pid, worktree });
    child.stdin.end(
      [
        'Implement the reviewed brief below in the current checkout.',
        'Make a Git commit for the implementation. Then write report.json outside the commit.',
        'The report must be a JSON object with a summary string, a commands array of objects with command and result strings, and an openQuestions array of strings.',
        'Reviewed brief:',
        brief,
      ].join('\n'),
    );
    const { code, signal } = await completion;
    if (code !== 0) throw new Error(`Sandboxed Codex exited with ${signal || code}`);
  } catch (error) {
    child.kill();
    await completion.catch(() => {});
    throw error;
  }
  const report = await readReport(worktree);
  const commit = await verifyCommit(worktree, baseCommit);
  return { worktree, commit, report };
}

export async function runImplementation({ dir, config, runId, apiKey, model, codexBin, brief, checkpoint }) {
  const relay = await startInferenceRelay({ apiKey, model });
  try {
    const checkout = await createWorktree(dir, config, runId);
    return await runCodex({ ...checkout, brief, codexBin, relay: { socket: relay.socket, model }, checkpoint });
  } catch (error) {
    if (relay.upstreamStatus) throw new Error(`CLIProxyAPI Responses returned HTTP ${relay.upstreamStatus}`);
    throw error;
  } finally {
    await relay.close();
  }
}
