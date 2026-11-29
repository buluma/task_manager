# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Gr8r Studio: a plain-JavaScript (ES modules, no framework) project manager bundled by Vite, plus a dependency-free Node server and a `gr8r` CLI. The README and `docs/` cover usage, the source layout and every route; this file covers what takes several files to see.

## Commands

```bash
bun install                          # bun.lock is the lockfile; there is no package-lock.json
bun run dev                          # Vite on :5173 (proxies /api to 127.0.0.1:8787)
bun run build                        # production build into dist/
bun run test                         # bun test --isolate: server, CLI and src/core unit tests
bun run test:node                    # the same files under node --test
bun test server/tasks.test.js        # one file
bun test -t "cancelled" server/tasks.test.js   # one test by name
bun run lint && bun run format:check # both run in CI, along with both test runs and build
bun fmt <files>                      # Prettier-compatible, reads .prettierrc.json (printWidth 160); run it on what you touched
```

CI (`.github/workflows/ci.yml`) runs lint, `format:check`, `test`, `test:node` and build. Bun is the package manager, script runner and test runner (`.bun-version` pins CI's), but the server and CLI still run on Node in production: Node 22.23.4 is the minimum for the app, server and CLI, and keep the tests passing under both runtimes. `server/app-harness.js` loads the app's code with a Bun plugin under Bun and `module.registerHooks` (Node 22.15+) under Node. `bun test` runs every file in one process unless `--isolate` is passed, so keep that flag: test files set globals Node never shared between files. `bunfig.toml` turns off Bun's own `.env` loading, so `server/env.js` stays the only reader and `GR8R_ENV_FILE=` still means none; without it every `bun` command in the repo, tests and rehearsal servers included, picks up the live token and URL. Check `bun run lint` by its exit code, not by the last line of output.

## Architecture

**One state object, two writers.** The workspace is a single JSON object (`data`, `prefs`, `views`). The browser app owns it in `src/core/store.js` (`S`), caches it in IndexedDB (`src/core/persist.js`; localStorage only where IndexedDB is missing, since the state outgrew its quota) and syncs the whole thing through `GET/PUT /api/state` with a revision number (`src/core/sync.js`); a 409 means someone else saved first: the tab merges its save with theirs record by record (`src/core/merge.js`; theirs wins a same-field clash), adopts the result through `gr8r:merged` in `src/main.js` and saves again, and only stops writing until reload if the server keeps moving. The server (`server/app.js`) stores it as one file, `~/.gr8r/state.json`, and the task, project, priority, agent and notification APIs mutate it too.

**The app and the server share their writes.** Every change the API makes to tasks, projects, subtasks, comments, archives, members and teams runs the same code the app runs, in `src/core/` (`tasks.js` and `projects.js` for creating and changing tasks and projects, `subtasks.js`, `comments.js`, `archive.js`, `members.js`, `teams.js`, all logging through `activity.js`; also `constants.js`, `priorities.js` and `labels.js` (the workspace's priority scale and labels, with the live `PR` and `LB` the app draws from), `cycles.js`, `recur.js`, `markdown.js`). Each side keeps only its own part around those calls: the app its highlight effects, toasts and form handling; the server validation, its create defaults (a task in the backlog assigned to `data.me`, a project with no due date in its lead's team), description rendering and agent notifications. Nothing the API writes is mirrored any more; keep it that way by putting any new shared change in `src/core/`. `server/parity.test.js` drives the app's real handlers and the matching API routes on the same state and compares the results; add a case when you add a field or an action. Each server write runs on a `structuredClone` of the state inside `mutate` in `app.js`, validates before it mutates, and is persisted before it becomes current.

**Attribution.** `X-Gr8r-Agent` (`gr8r --as NAME`) sets a transient `data.actor` on the cloned state for the length of one request; `actorOf(data)` in `server/tasks.js` is what logs and comments use for `by`. It is deleted before saving, so never persist it. A task an agent creates is assigned to that agent (an explicit assignee still wins), and an agent that creates or changes a task, or creates a project, joins that project's members (`joinProject` in `server/tasks.js`); other defaults, like a new project's lead, keep using `data.me`.

**Rendering.** Pages and views are functions returning HTML strings from the store; interactions use `data-a="name"` and are delegated to the action table `A` (details in `docs/architecture.md`). New pure logic goes in `src/core/` with a test next to it (see `inbox.js`, `pr-links.js`, `cycles.js`), because UI modules have no tests.

**Icons** come from a Vite plugin (`vite.config.js`) that bundles every Lucide icon whose name appears as a quoted kebab-case string anywhere in `src/`. Naming an icon in a string is enough; there is no import.

## Adding or changing a task status

A status is spread over several places, and missing one fails quietly: `STATUSES` in `src/core/constants.js` (the popovers, board, filters and counts all derive from it), `--st-<id>` in all three blocks of `src/styles/tokens.css`, the icon branch in `stIcon` (`src/ui/helpers.js`), and the CLI help in `bin/gr8r.js`. Use `isOpen(t)` from `src/core/store.js` instead of comparing to `'done'`, so done and cancelled both count as closed. The status popover's number hotkeys are a regex in `src/actions/keyboard.js`.

## The live server

Since 2026-11-21 (GR8R-111) production runs on **heimdal**, a Raspberry Pi 5 on the tailnet as `shadownet` (`100.110.136.4`; `ssh heimdal` on the LAN, `ssh heimdal-ts` over Tailscale), from its own checkout `~/Documents/GitHub/task_manager`, under the systemd user unit `gr8r-server` (`~/.gr8r/run-server.sh`, listening on the Tailscale address and 127.0.0.1, data in `~/.gr8r/state.json` there). It runs Node 22.23.4 from `~/.local/opt/node-v22.23.4-linux-arm64`; the system Node is 20 and other services on heimdal use it, so leave it alone. Browsers use `https://gr8r.opsio.space` (heimdal's Caddy, in `~/Documents/Heimdal/caddy`, tailnet only: it refuses LAN clients because `/api/state` and `/files` need no token) or `https://shadownet.tailb95e.ts.net:34449` (`tailscale serve` to 127.0.0.1:8787; port 8443 there belongs to another service); the CLI uses `http://100.110.136.4:8787`. Both hostnames are in `GR8R_ALLOWED_HOSTS` in `~/.gr8r/run-server.sh`.

The optional `gr8r-runner.timer` starts the `gr8r-runner.service` user unit from a separate checkout at `~/.local/share/gr8r-runner`. See [docs/runner.md](docs/runner.md) for setup and rollback.

This Mac checkout is for development: building here no longer changes the live app. The Mac's own server job (`com.buluma.gr8r-server`) is disabled; `com.buluma.gr8r-fallback` copies heimdal's `state.json`, `pr-seen.json` and `files/` into the Mac's `~/.gr8r` every hour (`~/.gr8r/fallback.log`), and `com.buluma.gr8r-health` checks heimdal hourly.

- Before deploying, test the merged `main` on heimdal in a detached worktree, never the live checkout: `git -C ~/Documents/GitHub/task_manager fetch origin && git -C ~/Documents/GitHub/task_manager worktree add --detach /tmp/gr8r-main-check origin/main`, then in it `bun install --frozen-lockfile`, `bun run test`, `bun run test:node`, `bun run lint`, `bun run format:check` and `GR8R_TEST_SANDBOX=1 bun test --isolate runner/implementation.test.js runner/inference.test.js`, and remove the worktree. Deploy only if all pass. This catches what neither GitHub CI nor the runner's review covers: the sandbox tests, which need Bubblewrap and a systemd user scope and are skipped everywhere else, tests that are timing-sensitive on the Pi (#192's status test passed in CI and failed on every heimdal run), and PRs that pass alone but break together.
- Deploy, after merging to `main`: `ssh heimdal-ts 'export PATH=$HOME/.local/opt/node-v22.23.4-linux-arm64/bin:$HOME/.local/bin:$PATH; cd ~/Documents/GitHub/task_manager && git pull --ff-only && bun run build && systemctl --user restart gr8r-server && if [ -d "$HOME/.local/share/gr8r-runner" ]; then git -C "$HOME/.local/share/gr8r-runner" pull --ff-only; fi'`. If the runner timer is active, stop scheduling and let the current tick finish before deploying, then restart the timer. The server serves `dist/` from disk, so a build there changes the live app at once; keep heimdal's checkout on `main`. To look at a branch, build elsewhere: `bunx vite build --outDir <dir>` and `bunx vite preview --outDir <dir>`.
- Server status and logs: `systemctl --user status gr8r-server` and `~/.gr8r/server.log`, `server.err.log` on heimdal.
- Never edit `state.json` by hand. Use the API or CLI (tasks, projects, priorities, members, teams, milestones); for anything they don't cover, the app's own `PUT /api/state` (read the state, change it, send it back with `baseRev`) is the supported route.
- Before a live write: `ssh heimdal-ts 'systemctl --user start gr8r-backup; tail -2 ~/.gr8r/backup.log'` and check for a `backed up to` line from just now (the last line is usually `pushed off-site`; failures go to `~/.gr8r/backup.err.log` there; the `gr8r-backup.timer` also runs it daily at 03:30), then rehearse on a copy (the Mac's hourly fallback `~/.gr8r/state.json` is one) with `GR8R_PORT=8799 GR8R_DATA=<copy> GR8R_TOKEN=<test> GR8R_ENV_FILE= node server/index.js`.
- Falling back to the Mac if heimdal is gone: `launchctl enable gui/$(id -u)/com.buluma.gr8r-server`, `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.buluma.gr8r-server.plist`, set `GR8R_URL=http://100.100.245.3:8787` in `.env` (browsers: `https://shadownet-m1.tailb95e.ts.net:8443`). The fallback job refuses to overwrite the Mac's state once that server is loaded, but bootout `com.buluma.gr8r-fallback` too.
- `.env` (gitignored) holds `GR8R_TOKEN`, `GR8R_URL` and `GR8R_GITHUB_TOKEN`, here and on heimdal; never print the tokens.
- `skills/gr8r/SKILL.md` is the agent skill for working the live server. `~/.claude/skills/gr8r/SKILL.md`, `~/.agents/skills/gr8r/SKILL.md` and `~/.codex/skills/gr8r/SKILL.md` are symlinks to it, so they follow `main`; update it in the same PR as a CLI or API change.
