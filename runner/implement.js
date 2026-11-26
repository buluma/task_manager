import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readConfig } from './eligibility.js';
import { runImplementation } from './implementation.js';

async function main() {
  const [project, codexBin, model, ...extra] = process.argv.slice(2);
  if (!project || !codexBin || !model || extra.length)
    throw new Error('Usage: node runner/implement.js PROJECT /path/to/native/codex MODEL < reviewed-brief.md');
  if (!process.env.GR8R_RUNNER_CLIPROXYAPI_API_KEY) throw new Error('Set GR8R_RUNNER_CLIPROXYAPI_API_KEY on the host');
  const dir = join(homedir(), '.gr8r', 'runner');
  const allowlist = await readConfig(join(dir, 'config.json'));
  if (!Object.hasOwn(allowlist, project)) throw new Error('Project is absent from the runner allowlist');
  const brief = await readFile('/dev/stdin', 'utf8');
  if (!brief.trim()) throw new Error('A reviewed brief is required on stdin');
  const result = await runImplementation({
    dir,
    config: allowlist[project],
    runId: randomUUID(),
    apiKey: process.env.GR8R_RUNNER_CLIPROXYAPI_API_KEY,
    model,
    codexBin,
    brief,
  });
  console.log(JSON.stringify({ worktree: result.worktree, commit: result.commit }));
}

main().catch(error => {
  console.error(`gr8r-implement: ${error.message}`);
  process.exitCode = 1;
});
