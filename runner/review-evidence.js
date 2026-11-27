import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { checkoutImportedCommit, commitHash, mirrorPath, sandbox, scopedSandbox, withToolchain } from './implementation.js';
import { captureOutput } from './review-output.js';

const exec = promisify(execFile);
const MAX_BUNDLE = 16 * 1024 * 1024;
const MAX_DIFF = 128 * 1024;
const MAX_TEST_OUTPUT = 64 * 1024;

export class ReviewDiffTooLarge extends Error {
  constructor(bytes) {
    super(`Diff too large to review: ${bytes} bytes (limit ${MAX_DIFF}). Split the change before retrying.`);
  }
}

const trustedGit = async (repo, ...args) => {
  try {
    return (await exec('git', ['-C', repo, '--no-replace-objects', ...args], { timeout: 60_000 })).stdout.trim();
  } catch {
    throw new Error(`Trusted review Git could not complete ${args[0]}`);
  }
};

export async function collectReviewEvidence({ dir, config, runId, round, baseCommit, worktree, commit }) {
  if (!commitHash(baseCommit) || !commitHash(commit)) throw new Error('Invalid review commit or base');
  if (typeof runId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(runId) || !Number.isSafeInteger(round) || round < 0) throw new Error('Invalid review attempt');
  const mirror = mirrorPath(dir, config.repo);
  const ref = `refs/gr8r/review/${runId}/${round}`;
  const root = join(dir, 'reviews');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(root, 'evidence-'));
  try {
    const bundle = join(temp, 'review.bundle');
    const checkout = join(temp, 'checkout');
    // Never run a host Git command against Codex's checkout or anything in its .git directory.
    let pack;
    try {
      ({ stdout: pack } = await exec(
        'bwrap',
        [
          ...sandbox(worktree, { readOnly: true }),
          '/usr/bin/sh',
          '-c',
          'GIT_GRAFT_FILE=/dev/null git --no-replace-objects bundle create /tmp/review.bundle HEAD "^$1" && cat /tmp/review.bundle',
          'bundle',
          baseCommit,
        ],
        { encoding: 'buffer', maxBuffer: MAX_BUNDLE, timeout: 60_000 },
      ));
    } catch {
      throw new Error('Could not export the implementation as a bounded Git bundle');
    }
    await writeFile(bundle, pack, { mode: 0o600, flag: 'wx' });
    await trustedGit(mirror, 'bundle', 'verify', bundle);
    await trustedGit(mirror, 'fetch', '--no-tags', '--no-write-fetch-head', '--', bundle, `HEAD:${ref}`);
    const imported = await trustedGit(mirror, 'rev-parse', '--verify', ref);
    if (imported !== commit || imported === baseCommit) throw new Error('Imported review commit differs from the implementation commit');
    await trustedGit(mirror, 'merge-base', '--is-ancestor', baseCommit, imported);

    await trustedGit(mirror, 'clone', '--no-local', '--no-checkout', '--single-branch', '--branch', config.base, '--', mirror, checkout);
    await trustedGit(checkout, 'fetch', '--no-tags', '--', mirror, imported);
    await trustedGit(checkout, 'remote', 'remove', 'origin');
    await checkoutImportedCommit(checkout, imported);
    const args = sandbox(checkout, { readOnly: true });
    const diff = await captureOutput(
      'timeout',
      ['--kill-after=10s', '60s', 'bwrap', ...args, '/usr/bin/git', 'diff', '--no-ext-diff', '--no-textconv', '--binary', baseCommit, imported],
      MAX_DIFF,
    );
    if (diff.code !== 0) throw new Error('Could not read the review diff');
    if (diff.bytes > MAX_DIFF) throw new ReviewDiffTooLarge(diff.bytes);
    const tests = await withToolchain(checkout, config.toolchain, async mounts => {
      const result = await captureOutput(
        'systemd-run',
        scopedSandbox([...sandbox(checkout, { ...mounts, readOnly: true }), '/usr/bin/sh', '-c', config.test]),
        MAX_TEST_OUTPUT,
      );
      return { passed: result.code === 0, output: result.output || (result.code === 0 ? '' : 'Test command did not complete successfully.') };
    });
    return { commit: imported, diff: diff.output, tests };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
