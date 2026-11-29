# Gr8r runner

The runner reads `~/.gr8r/runner/config.json`. Create it with mode `600` and one entry per allowlisted Gr8r project:

```json
{
  "GR8R": {
    "repo": "buluma/task_manager",
    "clone": "https://github.com/buluma/task_manager.git",
    "base": "main",
    "test": "bun run test:node",
    "toolchain": {
      "node": "/home/heimdal/.local/opt/node-v22.23.4-linux-arm64/bin/node",
      "bun": "/home/heimdal/.local/bin/bun",
      "cache": "/home/heimdal/.gr8r/runner/cache/gr8r"
    }
  }
}
```

Enable **Allow agent pickup** in the project settings or use `gr8r project set KEY --agent-pickup true`. The linked GitHub repository must match its allowlist entry. Mark individual tasks with the `agent-ready` label.

On Heimdal, with Runner and Codex registered as Gr8r agents (`gr8r agent add Runner`, `gr8r agent add Codex`) and `GR8R_URL` and `GR8R_TOKEN` configured, run one tick with `node runner/index.js`. The runner requires Linux with `/proc` and util-linux `flock` to serialize ticks. When idle, it ensures the label exists and posts one Needs you item for each candidate with a routing problem or missing dependency. A task is eligible when it is in Todo, unarchived, and every dependency is Done or Cancelled. The runner takes one task at a time, choosing the eligible task with the highest priority weight on the workspace's scale, then the earliest due date (tasks without one last), then the oldest. A task waiting on an open dependency gets its own Needs you item naming each blocking dependency and its status, for example a PR left in Review. Dependencies the runner will pick up itself (Todo with `agent-ready`) are left out of it. When an actionable blocker changes, the Inbox item shows the updated reason and becomes unread.

The runner saves the claim in `~/.gr8r/runner/claims.json` using the task's stable ID, then assigns the task to Codex, moves it to In Progress, and posts the run ID as Runner. An active claim holds the only slot. The runner records a pending stage before dispatching it. After interruption it waits for a worker whose PID, boot ID, and process start time still match or checks for saved evidence of stage completion. An unrecoverable stage marks the claim failed and posts one Needs you item, leaving the task In Progress.

Run `node runner/index.js status` on Heimdal from the runner checkout. It reports active when a live worker or tick lock holder matches an unfinished claim’s recorded identity, and interrupted when an unfinished claim has neither. With no unfinished claim, it reports a current publishing handoff or idle. It shows the task key, run ID, pending or current stage, elapsed time in seconds, last observed activity in UTC, and the current implementation attempt's log path if the file exists. Worker output advances activity even after the log reaches its limit. During steady output the runner saves activity at most every five seconds, and once more when the worker exits, so the last activity can trail the log by up to five seconds. Earlier claims may show `unknown` for activity or the task key. Status reads local runner state and requires no server connection or credentials.

To retry a failed task or reopen a finished task for pickup, move it to Todo and ensure it has the `agent-ready` label. The next eligible tick creates a fresh run ID.

The optional `toolchain` supplies absolute paths to the Node and Bun executables and a dedicated Bun package cache. Preseed the cache with the project's locked dependencies from a trusted revision: in a clean checkout of that revision on the host, run `bun install --frozen-lockfile --ignore-scripts --cache-dir=<cache>`. Repeat it when a reviewed change adds or updates a dependency. For both implementation and review, the runner installs in an offline sandbox with `--frozen-lockfile --ignore-scripts` and mounts the resulting dependencies read-only, except for an empty, disposable `node_modules/.vite-temp` where Vite writes its bundled config during a build. A configured project needs its cache populated before it can run. Projects that use only system tools can omit `toolchain`.

If a project relies on its own post-install step, for example a script that patches installed dependencies, set `toolchain.postInstall` to that command, such as `"postInstall": "node scripts/postinstall.js"`. It runs in the project directory inside the same offline install sandbox, after `bun install` and before the dependencies are mounted read-only, with the toolchain on `PATH`. Dependencies' own install scripts stay disabled. A failing command stops the run with a Needs you from Runner that names the command. It does not suggest refilling the cache.

## Briefing and review

To enable the review loop in `node runner/index.js`, register Claude with `gr8r agent add Claude` and set `GR8R_RUNNER_CLIPROXYAPI_API_KEY`, `GR8R_RUNNER_CLAUDE_MODEL`, `GR8R_RUNNER_CODEX_MODEL`, and `GR8R_RUNNER_CODEX_BIN` together. The last value is the absolute path to the native Codex binary. With all four variables unset, a tick only prepares the claim.

Claude turns the task into a brief containing scope, likely files, a failing test or reproduction to run first, and a definition of done. The same reply routes the task as routine or complex with a reason. The project's optional `routing` mode (`off`, `shadow` or `on`) decides whether that route chooses the review and implementation models; see [Model routing](model-routing.md). An unclear outcome or missing verification criteria raises one Needs you item from Claude. Imported task text and review evidence are supplied as data to a tool-free Claude request through CLIProxyAPI.

To include a clarification, start a comment on the task with `Runner context:` as the workspace owner. The runner saves marked comments and their IDs, subtasks and their completion states, the configured base branch, verification command and toolchain, and selected tracked path names from the resolved base commit. It prioritizes mentioned paths, then common project entry points. It reads path names from the trusted mirror and leaves external links unfetched. The saved snapshot goes to briefing, implementation, and review, including retries and revisions. The initial checkout uses its commit and independent tests use its verification command. Runner status shows the source counts, base commit and any context limits reached. Task context edits made after briefing starts apply to the next run. Changes to the configured base branch, verification command or toolchain escalate the active run before work continues or a PR is opened. Claims saved before toolchain snapshots were introduced escalate if the live configuration specifies a toolchain. Claims with no context snapshot use the live configuration.

After Codex implements the brief, the runner imports the candidate into its trusted mirror via a Git bundle. It uses a fresh checkout of the imported commit to collect the diff and rerun the project's configured test command in a read-only Bubblewrap sandbox. Tests can write temporary files under `/tmp`. The runner gives Claude the brief, diff, report, test result and its own host name (`runnerHost`), and tells Claude that the implementation and test rerun ran on that host, so a task that calls the machine by another name does not escalate over it. A change request starts a new Codex checkout from the imported commit, with Claude's notes. The runner escalates after two revisions and requires passing tests and a Claude approval for the exact commit before marking the claim approved. Briefing and review each allow three attempts for transient failures. These include a Claude reply cut off at the token limit, a reply that is not a single JSON object, and a review with no notes or notes over 4,000 characters. The runner saves each such reply as `runs/<run ID>-<round>-claude-<stage>-<attempt>.txt` (mode 600) and names the file in the error. If they run out, Runner raises Needs you with the last error. A failed offline install is not retried: Runner raises Needs you at once with the command that fills the cache. Each Claude call times out after three minutes. The test result uses the command's exit status and retains a bounded head and tail of its output. A diff larger than 128 KiB escalates with its measured size. Enable PR publishing with the host configuration below.

For a Claude escalation, the runner saves the full note (up to 4,000 characters) as the claim failure in `claims.json` and posts it as a Claude comment. The Needs you item includes an excerpt and the run ID for looking up the full note. If a tick is retried, the runner uses the saved note and checks for the run ID on the task before posting again.

## Implementation sandbox

The implementation code fetches each allowed repository into a runner-owned mirror under `repos/<owner>/<name>`. Each run gets a standalone checkout under `worktrees/<runId>` with independent Git objects and refs. Codex can commit there while the mirror stays outside the sandbox. The checkout is available for sandboxed review and bundle export. The runner can remove it once the run has been published.

Heimdal requires Bubblewrap, a systemd user manager, coreutils `timeout`, system Node for the in-sandbox bridge, and the native Codex binary. If the installation includes a sibling `codex-code-mode-host`, it is also mounted read-only. The sandbox runs in a 4 GiB scope with a 60-minute deadline. Only the checkout is writable on the host. The process gets a disposable home and temporary directory, read-only system binaries and libraries, an isolated network namespace, and a fresh environment. From the host's `/etc` only `/etc/alternatives` is mounted, read-only, because Debian links `which`, `awk` and other tools through it. The runner supplies its own `/etc/hosts` with only `localhost`, so tests that start local servers can resolve it. The host-side relay holds the CLIProxyAPI client key and forwards only `POST /v1/responses` for the configured model to Heimdal's CLIProxyAPI at `127.0.0.1:8317`. The sandbox reaches the relay through one private Unix socket. The key and host Codex login stay outside the sandbox. The relay drops fields for shared response state and rejects hosted tools, permits only the encrypted-reasoning inclusion used by Codex, and forwards up to 160 requests per run, or `GR8R_RUNNER_REQUEST_LIMIT` (a whole number from 1 to 1,000) from `runner.env`. The limit stops a runaway worker. A task that runs its tests many times can need more than a typical run: past the limit the relay answers with its own 429, not the provider's, and Runner reports that Codex reached the limit instead of only its exit code.

The host saves stdout and stderr in `runs/<runId>.log` outside the checkout with mode `600` and a limit of 512 KiB per stream. Treat the contents as untrusted agent output.

Runner tells three ways a Codex attempt can be stopped apart, and reports each one as a Needs you from Runner with its own reason and the log path. **Idle**: no output and no inference request for 10 minutes. A request still open at the relay never counts as idle, so a long inference call is safe. The longest quiet stretch seen on Heimdal so far was one 47-second call. **Lingered**: Codex wrote `report.json`, its last step, but stayed quiet for 60 seconds without exiting. Runner stops it and checks the candidate like any other. If the commit and report are valid, the run goes on to the independent tests and Claude's review, and the published task gets a note from Runner. If they are not valid, the run fails with that reason. **Deadline**: the attempt ran for the full 60 minutes and `timeout` stopped it. Any other non-zero exit is reported as before.

The implementation must produce a new commit descended from the starting commit and a `report.json` with a `summary` string, a `commands` array of objects with `command` and `result` strings, and an `openQuestions` array of strings. The runner rejects missing, oversized, symlinked or malformed reports. It also rejects a report included in the new commits or any other uncommitted changes.

To run a reviewed brief for an allowlisted project, supply the CLIProxyAPI client key to the host process as `GR8R_RUNNER_CLIPROXYAPI_API_KEY` and run:

```sh
node runner/implement.js GR8R /absolute/path/to/native/codex gpt-6.2-sol < reviewed-brief.md
```

The command prints the checkout path and validated commit. Run the isolation, relay and commit smoke tests on Heimdal with `GR8R_TEST_SANDBOX=1 bun test --isolate runner/implementation.test.js runner/inference.test.js`. They use a fixture executable and a simulated upstream. GitHub CI skips them, and the runner can't run them on a candidate: they need Bubblewrap and the systemd user manager, which the review sandbox shuts out, and running them on the host would run unreviewed code outside the sandbox. Run them on the merged `main` before each deploy instead (see the deploy steps in `CLAUDE.md`).

## Publishing handoff

After Codex has run, never run host-side Git in the checkout or point host-side Git at the checkout's Git directory. The worker can modify local Git configuration, hooks, and refs. Run any checkout inspection and bundle creation in the sandbox.

1. Inside the sandbox, export the implementation `HEAD` with `git bundle create`, using the selected base as its prerequisite.
2. Copy the bundle as a regular file into a private runner directory outside the checkout. From the trusted mirror, run `git bundle verify` and fetch only `HEAD` from that bundle into a separate local review ref.
3. In the mirror, confirm the imported commit matches the reviewed commit and descends from the selected base. Push that commit from the trusted mirror.

Refreshing the mirror for the next run prunes its local review refs. If the ref has been pruned, re-import the approved commit from the retained checkout using the steps above. The publisher must disable mirror push mode for the invocation and use an explicit refspec for the approved commit and PR branch. After publishing, clean up every attempt under `worktrees/<runId>-<round>`.

With both publishing variables unset, the runner records a manual publishing handoff after Claude approves the commit. Runner sends one Needs you item with the approved commit and the retained checkout location. The verdict, notes and independent test results are in the task’s record in `~/.gr8r/runner/claims.json`. The runner frees the slot and can pick up another task on the next tick. When no claim is active, `node runner/index.js status` shows the handoff and its commit if it is still the latest run outcome. Elapsed time stops at the handoff. A newer completed or failed run makes status report idle.

Use the approved commit and the sandboxed export and trusted mirror steps above to publish manually. Open a PR naming the task key, then link the PR and move the task to Review if the GitHub sync has not already done so.

### Enable PR publishing

Set `GR8R_RUNNER_GITHUB_REPO` to the allowlisted GitHub repositories the runner may publish to, separated by commas (for example `buluma/task_manager,buluma/openWA`), and supply `GR8R_RUNNER_GITHUB_TOKEN` in the runner's host environment. Use one fine-grained token restricted to exactly those repositories with Contents and Pull requests read/write permissions. A run for an allowlisted repository that is not listed stops after Claude's approval with a Needs you from Runner that names the approved commit. Leave Workflows permission disabled. Before enabling publishing for a repository, protect its default branch with a GitHub ruleset that requires human review and grants no bypass to the token owner. Configure Actions to default to read-only workflow tokens and disable Actions approval of pull requests. The runner uses its own publishing credential; `GR8R_GITHUB_TOKEN` is for the Gr8r server. Optionally set `GR8R_RUNNER_APP_URL` to the app's browser address, such as `https://gr8r.opsio.space` (not `GR8R_URL`, the API address the runner calls), to put a link to the Gr8r task in each PR description. It must be an http(s) address with no credentials, query or fragment; otherwise each tick stops with that error.

The runner verifies Claude's approval and passing tests for the exact commit in the trusted mirror, rejects changes to `.github/` anywhere in the implementation history, pushes only that commit to `fix/<KEY>-runner-<runId>`, and opens a PR ready for review; the ruleset's required human review still gates the merge. The PR description stands on its own: the task link when `GR8R_RUNNER_APP_URL` is set, Claude's brief (scope, definition of done, first verification, likely files), Codex's summary, commands and open questions, and Claude's verdict and notes. Model-written text in it is fenced and wrapped at 100 columns, since GitHub does not wrap code blocks, and closing or linking keywords in it get a zero-width space, so it cannot close a GitHub issue or link the PR to another Gr8r task. Codex's commands and results and the routing models start collapsed. It attaches the PR link, Codex's implementation report, and Claude's verdict with independent test evidence to the Gr8r task before moving it to Review. On retry it finds the same branch and PR and attaches only missing comments. Merge and Redmine updates stay manual.

## Run the service on Heimdal

Use a separate checkout at `~/.local/share/gr8r-runner` and keep it on merged `main`. Create it with `git clone --branch main https://github.com/buluma/task_manager.git ~/.local/share/gr8r-runner`. Node 22.23.4 lives at `~/.local/opt/node-v22.23.4-linux-arm64`. Run the following from the runner checkout. Existing configuration files are preserved.

```sh
install -d -m 700 ~/.gr8r/runner
touch ~/.gr8r/runner/runner.env
chmod 600 ~/.gr8r/runner/runner.env
systemd-analyze --user verify runner/systemd/gr8r-runner.service runner/systemd/gr8r-runner.timer
systemctl --user link "$PWD/runner/systemd/gr8r-runner.service" "$PWD/runner/systemd/gr8r-runner.timer"
```

`systemctl --user link` puts symlinks to the checkout's unit files in `~/.config/systemd/user/`, so the units follow the checkout. After a pull that changes them, run `systemctl --user daemon-reload`.

Put the Gr8r URL and token, CLIProxyAPI settings, and scoped publishing settings described above in `~/.gr8r/runner/runner.env` as `KEY=value` entries. Node 22 also accepts an optional `export` prefix. The service reads only this file and requires mode `600`. Set up the mode-`600` `config.json`, register the runner agents, and preseed the pilot repository's dependency cache before enabling pickup.

Run a manual tick with `systemctl --user start gr8r-runner.service`. When the configuration is ready, run `systemctl --user enable --now gr8r-runner.timer`. The timer starts one tick every minute and systemd keeps a long-running service activation from overlapping the next tick. Check `systemctl --user show gr8r-runner.service -p Result` for `Result=success` after an idle tick, then use `systemctl --user list-timers gr8r-runner.timer` to see the next and last trigger. Read timestamped service logs with `journalctl --user -u gr8r-runner.service`. Codex transcripts are under `~/.gr8r/runner/runs/`.

A tick runs the active claim's stages back to back, saving each before the next starts, and re-reads the workspace before each one. It stops when a stage makes no progress (a worker still running, a failed attempt that will retry on a later tick, or an unconfigured stage), when the run finishes or fails, or once it has spent 30 minutes. A stage already started then runs to completion, so a tick can last up to about 30 minutes plus one Codex attempt; check `node runner/index.js status` before stopping it for a deploy. The next task starts on a later tick.

To pause the runner without touching systemd, for example at a usage limit, use **Pause runner** in Settings → Access & automations, or `gr8r runner pause`. The setting is saved in the workspace (`data.runner`), so it survives server and runner restarts; without it the runner runs. Before each stage a tick re-reads the workspace and, when paused, stops: it claims nothing, and starts no stage, so a stage already under way finishes and is saved first. It then reports `paused` through `PATCH /api/runner`, and Settings and `gr8r runner` move from Pausing to Paused. Resume (the button, or `gr8r runner resume`) lets the next tick continue the saved claim through the usual recovery, or pick up eligible work when no claim is active; that tick reports `running`. A stage the runner was in the middle of is never run twice, and the same task is never claimed twice.

To pause scheduling, for a deploy for example, run `systemctl --user stop gr8r-runner.timer`, and `systemctl --user start gr8r-runner.timer` to resume. Let the active tick finish, or interrupt it and its worker scopes with `systemctl --user stop gr8r-runner.service gr8r-runner.slice`. Don't pause with `disable`: for a linked unit it also removes the link, and a later `enable gr8r-runner.timer` then fails with "Unit file ... does not exist". Use `systemctl --user disable --now gr8r-runner.timer` only to turn the runner off for good. To turn it back on, link and enable it again from the checkout with `systemctl --user enable --now ~/.local/share/gr8r-runner/runner/systemd/gr8r-runner.timer`, then check `systemctl --user list-timers gr8r-runner.timer`. To roll back, keep the timer stopped, deploy the previously verified runner revision, and reload systemd. Keep the runner configuration, claims, and logs so restart recovery can reconcile unfinished work.
