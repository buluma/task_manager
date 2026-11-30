import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { linkTo } from '../src/core/links.js';
import { RUN_CONFIGURATION_CHANGED, scopedRepositoryConfig } from './context.js';
import { cleanupWorktree, commitHash, mirrorPath } from './implementation.js';

const exec = promisify(execFile);
export const validPublishRepo = repo => /^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[\w.-]+$/i.test(repo) && !/\/\.+$/.test(repo);

async function git(mirror, args, env) {
  try {
    return (await exec('git', ['-C', mirror, '--no-replace-objects', ...args], { env, timeout: 120_000 })).stdout;
  } catch (error) {
    // Keep remote text and credentials out of the Inbox. Report the HTTP status when Git supplies it.
    const status = /The requested URL returned error: ([45]\d{2})/.exec(error.stderr || '')?.[1];
    throw new Error(`Trusted mirror could not complete ${args[0]}${status ? ` (HTTP ${status})` : ''}`);
  }
}

// GitHub never wraps a code block, so a long line scrolls sideways. Break lines at spaces, and split a word longer than
// a whole line.
const WIDTH = 100;
function wrap(line) {
  if (line.length <= WIDTH) return [line];
  const rows = [];
  // Null until a row starts, so indentation and repeated spaces inside a row are kept.
  let row = null;
  for (const word of line.split(' ')) {
    if (row !== null && row.length + 1 + word.length > WIDTH) {
      rows.push(row);
      row = null;
    }
    row = row === null ? word : `${row} ${word}`;
    while (row.length > WIDTH) {
      // Never split a surrogate pair, which would put invalid text in the request.
      const cut = /[\uD800-\uDBFF]/.test(row[WIDTH - 1]) ? WIDTH - 1 : WIDTH;
      rows.push(row.slice(0, cut));
      row = row.slice(cut);
    }
  }
  return [...rows, row];
}

function evidence(value) {
  // Keep the model's text inside a fenced code block, so its Markdown, links and mentions do not render on GitHub.
  const lines = String(value ?? '')
    .slice(0, 12_000)
    .split(/\r\n?|\n/)
    .flatMap(wrap);
  return ['```', ...lines.map(line => line.replace(/^(\s*)(?=`{3})/, '$1> ')), '```'].join('\n');
}

// Model prose renders as ordinary text, so it wraps to the width of the page. Backslash escapes stop Markdown and HTML,
// but GitHub still links @mentions, #refs, GH- refs, URLs and www addresses after an escape, so a zero-width space breaks
// each of those. Escaping makes the text longer, so the result has its own cap; with the 12,000-character code blocks
// the whole body stays under GitHub's 65,536-character limit.
const ZWSP = '\u200b';
const MAX_PROSE = 16_000;
// GitHub renders math between dollar signs even when they are escaped; a span is its documented way out.
const escapeChar = char => (char === '$' ? '<span>$</span>' : /[!-/:-@[-`{-~]/.test(char) ? `\\${char}` : char);
function proseText(value) {
  const lines = [];
  let budget = MAX_PROSE;
  let cut = false;
  const raws = String(value ?? '')
    .slice(0, 12_000)
    .split(/\r\n?|\n/);
  for (const [index, raw] of raws.entries()) {
    const line = raw
      .replace(/\t/g, '    ')
      .replace(/[@#]/g, `$&${ZWSP}`)
      .replace(/:\/\//g, `:${ZWSP}//`)
      .replace(/\b(www|gh)(?=[.-])/gi, `$1${ZWSP}`);
    const indent = line.trim() ? line.length - line.trimStart().length : 0;
    // Leading spaces would be dropped or start an indented code block; non-breaking spaces keep the indent.
    const pieces = line.trim() ? [...'\u00a0'.repeat(indent), ...[...line.slice(indent)].map(escapeChar)] : [];
    let text = '';
    // Stop between escaped characters, so the cap never leaves half an escape, span or surrogate pair.
    for (const piece of pieces) {
      if (text.length + piece.length > budget) {
        cut = true;
        break;
      }
      text += piece;
    }
    lines.push(text);
    budget -= text.length + 1;
    if (!cut && budget < 0 && index < raws.length - 1) cut = true;
    if (cut) break;
  }
  const text = lines.join('\n');
  return cut ? `${text}\n\n(Cut to fit the PR description.)` : text;
}

// Long evidence starts collapsed. The summary is the runner's own text, never the model's.
const folded = (summary, block) => `<details>\n<summary>${summary}</summary>\n\n${block}\n\n</details>`;

// GitHub's closing keywords and the words the Gr8r server's PR finder reads before a task key (BODY_WORDS in
// server/github.js). It scans the whole body, code blocks included, so these words in model text get a zero-width space
// after them: a quoted "fixes GR8R-1" or "closes #7" must not link or close anything.
const LINKING_WORDS = /\b(implements|implement|fixes|fix|fixed|closes|close|closed|resolves|resolve|resolved|part of|step of)(?=:?\s)/gi;
const unlinked = value => String(value ?? '').replace(LINKING_WORDS, `$1${ZWSP}`);
const quoted = value => evidence(unlinked(value));
const prose = value => proseText(unlinked(value));

// GR8R_RUNNER_APP_URL is the browser address of the Gr8r app (not GR8R_URL, the API address the runner calls), used
// for the task link in each PR. Unset means no link.
export function appPage(value) {
  if (!String(value ?? '').trim()) return null;
  let url;
  try {
    url = new URL(String(value).trim());
  } catch {
    url = null;
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error("GR8R_RUNNER_APP_URL must be the app's http(s) address with no credentials, query or fragment");
  return url.origin + url.pathname;
}

function modelsText({ mode, route, reason, review, implementation, proposed }) {
  const lines = [`Routing: ${mode}`, `Route: ${route ? `${route} (${reason})` : 'none'}`, `Review: ${review}`, `Implementation: ${implementation}`];
  if (proposed) lines.push(`Routing on would use: review ${proposed.review}, implementation ${proposed.implementation}`);
  return lines.join('\n');
}

// The PR body stands on its own: what was asked (Claude's brief), what changed (Codex's report) and the review.
export function prBody({ task, claim, commit, test, marker, app }) {
  const { brief, implementation, review, models } = claim;
  const { summary, commands, openQuestions } = implementation.report;
  const parts = [`Implements ${task.key}.`];
  if (app) parts.push(`Gr8r task: ${linkTo(app, 'task', task.key)}`);
  if (brief)
    parts.push(
      '## Task',
      prose(
        [
          `Scope: ${brief.scope}`,
          `Definition of done: ${brief.done}`,
          `First verification: ${brief.failingTest}`,
          `Likely files: ${brief.files.join(', ')}`,
        ].join('\n\n'),
      ),
    );
  parts.push(
    '## Implementation (Codex)',
    prose(`${summary}\n\nOpen questions\n${openQuestions.join('\n') || 'None'}`),
    folded(`Commands and results (${commands.length})`, quoted(commands.map(({ command, result }) => `${command}\n${result}`).join('\n\n') || 'None')),
    '## Review (Claude)',
    `Claude approved commit \`${commit}\` after an independent test rerun passed. Test output and the full evidence are on the Gr8r task.`,
    prose(`Test command: ${test}\n\n${review.notes}`),
  );
  if (models) parts.push(folded('Models', quoted(modelsText(models))));
  parts.push(marker);
  return parts.join('\n\n');
}

export function createPublishStages({ dir, repo, token, appUrl, routeFor, api, fetchGitHub = fetch, execGit = git }) {
  if (typeof repo !== 'string' || !validPublishRepo(repo) || typeof token !== 'string' || !token.trim())
    throw new Error('Publishing needs a GitHub repository and a scoped token');
  const app = appPage(appUrl);
  repo = repo.toLowerCase();
  const owner = repo.split('/')[0];
  const mirror = mirrorPath(dir, repo);
  const remote = `https://github.com/${repo}.git`;
  const pulls = `https://api.github.com/repos/${repo}/pulls`;

  async function github(url, body) {
    const response = await fetchGitHub(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GitHub ${body ? 'PR creation' : 'PR lookup'} returned HTTP ${response.status}`);
    }
    return response.json();
  }

  async function publish(claim, _checkpoint, task) {
    const commit = claim.implementation?.commit;
    const route = routeFor(task);
    if (
      claim.phase !== 'approved' ||
      !commitHash(commit) ||
      !commitHash(claim.originalBase) ||
      commit === claim.originalBase ||
      claim.review?.verdict !== 'approve' ||
      claim.review.tests?.passed !== true ||
      claim.review.commit !== commit ||
      !route ||
      route.projectId !== claim.routing?.projectId ||
      route.repo !== claim.routing?.repo ||
      route.repo.toLowerCase() !== repo ||
      !['progress', 'review'].includes(task.status) ||
      !/^[A-Z][A-Z0-9]{1,5}-\d+$/.test(task.key) ||
      !/^[a-zA-Z0-9-]+$/.test(claim.runId) ||
      !Number.isSafeInteger(claim.reviewRound) ||
      claim.reviewRound < 0 ||
      claim.reviewRound > 2
    )
      return { runnerFailure: 'Publishing needs a matching approval, passing tests and unchanged routing to the configured GitHub repository.' };

    const config = scopedRepositoryConfig(route.config, claim.context?.repository);
    if (!config) return { escalate: RUN_CONFIGURATION_CHANGED };

    const path = `/api/tasks/${encodeURIComponent(task.key)}`;
    const canAttach = current =>
      current.id === task.id && !current.archived && current.project === route.projectId && ['progress', 'review'].includes(current.status);
    if (!canAttach((await api(path)).task)) return { runnerFailure: 'The task changed before publication.' };

    const ref = `refs/gr8r/review/${claim.runId}/${claim.reviewRound}`;
    if ((await execGit(mirror, ['rev-parse', '--verify', `${ref}^{commit}`])).trim() !== commit)
      return { runnerFailure: 'The commit in the trusted mirror differs from the approved commit.' };
    await execGit(mirror, ['merge-base', '--is-ancestor', claim.originalBase, commit]);
    const githubChanges = await execGit(mirror, ['log', '--full-history', '--format=%H', `${claim.originalBase}..${commit}`, '--', '.github']);
    if (githubChanges.trim()) return { runnerFailure: 'The implementation changes .github/. A human must publish GitHub configuration changes.' };

    // The stable run suffix lets a retry find the branch even if the task title has changed.
    const branch = `fix/${task.key}-runner-${claim.runId}`;
    const { base, test } = config;
    const marker = `Gr8r run: ${claim.runId}`;
    const url = pulls + '?' + new URLSearchParams({ state: 'all', head: `${owner}:${branch}`, per_page: '2' });
    const existing = await github(url);
    if (!Array.isArray(existing) || existing.length > 1) throw new Error('GitHub returned ambiguous results for the run branch');
    let pr = existing[0];
    if (!pr) {
      const env = {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_COUNT: '4',
        GIT_CONFIG_KEY_0: `http.${remote}.extraHeader`,
        GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
        GIT_CONFIG_KEY_1: 'credential.helper',
        GIT_CONFIG_VALUE_1: '',
        GIT_CONFIG_KEY_2: 'http.followRedirects',
        GIT_CONFIG_VALUE_2: 'false',
        GIT_CONFIG_KEY_3: 'push.followTags',
        GIT_CONFIG_VALUE_3: 'false',
        GIT_ASKPASS: '/usr/bin/false',
        GIT_TRACE: '0',
        GIT_TRACE_CURL: '0',
        GIT_CURL_VERBOSE: '0',
      };
      const destination = `refs/heads/${branch}`;
      const previous = (await execGit(mirror, ['ls-remote', '--refs', '--', remote, destination], env)).trim();
      if (previous && previous !== `${commit}\t${destination}`) return { runnerFailure: 'The run branch already points at a different commit.' };
      // Use the canonical URL rather than the mirror's origin remote, whose mirror mode applies to pushes.
      if (!previous) await execGit(mirror, ['push', '--', remote, `${commit}:${destination}`], env);
      pr = await github(pulls, {
        title: `${task.key} ${task.title.replace(/\s+/g, ' ').trim()}`.slice(0, 220),
        head: branch,
        base,
        body: prBody({ task, claim, commit, test, marker, app }),
      });
    }
    if (
      pr.state !== 'open' ||
      pr.head?.sha !== commit ||
      pr.head.ref !== branch ||
      pr.base?.ref !== base ||
      pr.head.repo?.full_name?.toLowerCase() !== repo ||
      pr.base.repo?.full_name?.toLowerCase() !== repo ||
      !pr.body?.split(/\r?\n/).includes(marker) ||
      !Number.isSafeInteger(pr.number) ||
      pr.number < 1 ||
      pr.html_url?.toLowerCase() !== `https://github.com/${repo}/pull/${pr.number}`
    )
      return { runnerFailure: 'The GitHub PR does not match this run, approved commit and base branch.' };

    const commentsPath = path + '/comments';
    const { task: current } = await api(path);
    if (!canAttach(current)) return { runnerFailure: 'The task changed before the PR and evidence could be attached.' };
    const { comments } = await api(commentsPath);
    const comment = async (agent, text) => {
      if (!comments.some(item => item.text === text)) await api(commentsPath, { text }, 'POST', agent);
    };
    const report = claim.implementation.report;
    const commands = report.commands.map(({ command, result }) => `${command}\n${result}`).join('\n\n');
    const questions = report.openQuestions.join('\n') || 'None';
    await api(path + '/pr-link', { url: pr.html_url }, 'POST', 'Runner');
    await comment(
      'Codex',
      `Implementation report for run ${claim.runId} (\`${commit}\`)\n\n${evidence(report.summary + '\n\nCommands and results\n' + commands + '\n\nOpen questions\n' + questions)}`,
    );
    if (claim.implementation.stoppedAfterReport)
      await comment(
        'Runner',
        `Run ${claim.runId}: Codex did not exit after writing report.json, so Runner stopped it. Commit \`${commit}\` still passed validation, the independent test run and Claude's review.`,
      );
    await comment(
      'Claude',
      `Review for run ${claim.runId} (\`${commit}\`)\n\nVerdict: approve. Independent tests passed.\n\n${evidence(claim.review.notes + '\n\nTest output\n' + claim.review.tests.output)}`,
    );
    const { task: beforeMove } = await api(path);
    if (!canAttach(beforeMove)) return { runnerFailure: 'The task changed before it could be moved to Review.' };
    if (beforeMove.status === 'progress') await api(path, { status: 'review' }, 'PATCH', 'Runner');
    const { task: updated } = await api(path);
    if (updated.id !== task.id || updated.status !== 'review') throw new Error('Could not verify that the task is in Review');
    return { publication: { url: pr.html_url, branch, commit, repo, base } };
  }

  return {
    published: { retryLimit: 3, start: publish },
    done: {
      retryLimit: 3,
      async start(claim) {
        for (let round = 0; round <= claim.reviewRound; round++) await cleanupWorktree(dir, `${claim.runId}-${round}`);
        return { worktree: null };
      },
    },
  };
}

// GR8R_RUNNER_GITHUB_REPO lists the allowlisted repositories the runner may publish to, separated by commas.
// The one publishing token must be scoped to exactly these repositories.
export function publishRepos(value, config) {
  const allowlisted = new Set(Object.values(config).map(entry => entry.repo.toLowerCase()));
  const repos = [];
  for (const repo of String(value ?? '')
    .split(',')
    .map(repo => repo.trim())
    .filter(Boolean)) {
    if (!validPublishRepo(repo)) throw new Error(`GR8R_RUNNER_GITHUB_REPO has an invalid repository: ${repo}`);
    if (!allowlisted.has(repo.toLowerCase())) throw new Error(`Publishing to ${repo} requires it in the runner allowlist`);
    if (!repos.includes(repo.toLowerCase())) repos.push(repo.toLowerCase());
  }
  return repos;
}

// Each claim publishes through the stages for its own repository. An allowlisted repository that is not listed
// for publishing stops after Claude's approval, so the owner can publish it by hand.
export function createPublishRouter({ repos, create = createPublishStages, ...options }) {
  const byRepo = new Map(repos.map(repo => [repo.toLowerCase(), create({ ...options, repo })]));
  const stagesFor = claim => byRepo.get(String(claim.routing?.repo).toLowerCase());
  return {
    published: {
      retryLimit: 3,
      start(claim, checkpoint, task) {
        const stages = stagesFor(claim);
        if (stages) return stages.published.start(claim, checkpoint, task);
        return {
          runnerFailure: `Claude approved commit \`${claim.implementation?.commit}\`, but publishing is not enabled for ${claim.routing?.repo}. Add it to GR8R_RUNNER_GITHUB_REPO and the publishing token, or push the approved commit yourself.`,
        };
      },
    },
    done: {
      retryLimit: 3,
      start: (claim, checkpoint, task) => (stagesFor(claim) ?? byRepo.values().next().value).done.start(claim, checkpoint, task),
    },
  };
}
