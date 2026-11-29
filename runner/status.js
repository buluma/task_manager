import { lstat } from 'node:fs/promises';
import { activeClaim, hasLiveClaimLock, linuxWorkerIdentity, readClaims } from './claims.js';
import { commitHash, implementationAttemptId, runLogPath, worktreePath } from './implementation.js';

const outcomeTime = claim => (Number.isSafeInteger(claim.activityAt) ? claim.activityAt : claim.startedAt);

export async function runnerStatus(dir, file) {
  const claims = await readClaims(file);
  const active = activeClaim(claims);
  const claim =
    active?.[1] ?? Object.values(claims).sort((a, b) => outcomeTime(b) - outcomeTime(a) || Number(b.phase === 'handoff') - Number(a.phase === 'handoff'))[0];
  if (!claim || (!active && claim.phase !== 'handoff')) return 'Status: idle';

  const live =
    active && ((claim.pid && claim.workerIdentity && (await linuxWorkerIdentity(claim.pid)) === claim.workerIdentity) || (await hasLiveClaimLock(file)));
  const stage = claim.pending ?? claim.phase;
  const taskKey = typeof claim.taskKey === 'string' && /^[A-Z][A-Z0-9]{1,5}-\d+$/.test(claim.taskKey) ? claim.taskKey : 'unknown';
  const runId = /^[a-zA-Z0-9-]{1,128}$/.test(claim.runId) ? claim.runId : 'unknown';
  const elapsed = Math.floor(Math.max(0, (active ? Date.now() : outcomeTime(claim)) - claim.startedAt) / 1000);
  const activity = new Date(Number.isSafeInteger(claim.activityAt) ? claim.activityAt : NaN);
  const lines = [
    `Status: ${active ? (live ? 'active' : 'interrupted') : 'handoff'}`,
    `Task: ${taskKey}`,
    `Run ID: ${runId}`,
    `Stage: ${stage}`,
    `Elapsed: ${elapsed}s`,
    `Last activity: ${Number.isNaN(activity.getTime()) ? 'unknown' : activity.toISOString()}`,
  ];
  if (claim.phase === 'handoff' && commitHash(claim.implementation?.commit)) lines.push(`Commit: ${claim.implementation.commit}`);
  if (claim.context) {
    const { task, repository, omitted } = claim.context;
    lines.push(
      `Context: ${task.subtasks.length} subtasks, ${task.clarifications.length} owner comments, ${repository.paths.length} tracked paths at ${repository.baseCommit}`,
    );
    if (omitted.length) lines.push(`Context limited: ${omitted.join(', ')}`);
  }
  if (claim.pending === 'implementing' && runId === claim.runId) {
    const log = runLogPath(worktreePath(dir, implementationAttemptId(claim)));
    const info = await lstat(log).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info?.isFile()) lines.push(`Log: ${log}`);
  }
  return lines.join('\n');
}
