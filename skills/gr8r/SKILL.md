---
name: gr8r
description: Work ShadowWalker's personal task server (Gr8r Studio) through its `gr8r` CLI and HTTP API. Use when asked to add, list, update, complete, cancel, move, archive, restore, comment on, label, plan or clean up tasks, projects, priorities, labels, subtasks or dependencies on that server; to manage members, teams or project milestones; to link GitHub PRs to tasks, register agents, raise or read Inbox items; to bulk import or fix task data; or to check, restart or troubleshoot the gr8r server. Triggers on "gr8r", "my tasks", "task server", "add a task", "task manager API/CLI".
---

# gr8r: tasks, projects, people and the Inbox from the shell

Gr8r Studio is a personal task manager. One server holds the whole workspace; the browser app, the `gr8r` CLI and the HTTP API all read and write the same state. The data is real and in daily use: treat every write as production.

## Where things are

- Repo: `buluma/task_manager` (Node, no runtime dependencies), checked out on the Mac at `/Users/shadowwalker/Documents/GitHub/task_manager` (development) and on heimdal at `~/Documents/GitHub/task_manager` (the live server). `docs/api.md` lists every route and `docs/cli.md` every command. This skill lives in the repo as `skills/gr8r/SKILL.md`; on each machine the copies under `~/.claude`, `~/.agents` and `~/.codex` are symlinks to that machine's checkout, so edit it on the Mac, through a PR, and it reaches heimdal with the next deploy.
- Server: on **heimdal** (Raspberry Pi 5, tailnet name `shadownet`; `ssh heimdal-ts`) since 2026-11-21. `http://100.110.136.4:8787` is what the CLI uses, and `https://gr8r.opsio.space` is for browsers (heimdal's Caddy, tailnet only; `https://shadownet.tailb95e.ts.net:34449` through `tailscale serve` works too; HTTPS is what makes Copy link and other secure-page features work). Tailnet only. Tailscale must be up. It runs as the systemd user unit `gr8r-server` from heimdal's checkout `~/Documents/GitHub/task_manager`. The Mac repo above is for development; its own server job is disabled and it keeps an hourly fallback copy of the data in its `~/.gr8r`.
- Data: `~/.gr8r/state.json` on heimdal (one JSON file, revision-numbered). Never edit it by hand while the server runs; go through the API or CLI.
- Config: the repo's gitignored `.env` holds `GR8R_TOKEN` and `GR8R_URL`. The CLI and server load it themselves, so `gr8r ...` works from any directory with nothing exported. **Never print, log, paste or commit the token.** Use `grep '^GR8R_TOKEN=' .env | cut -d= -f2-` into a variable if you need it for curl, and never echo it.
- CLI: `gr8r` (npm-linked from the repo's `bin/gr8r.js` on the Mac; on heimdal `~/.local/bin/gr8r`, a wrapper that runs it on Node 22, since heimdal's system Node is 20). `gr8r help` prints the full usage.
- Backups: on heimdal, the systemd timer `gr8r-backup.timer` (script `~/.gr8r/backup.sh`) snapshots `state.json` and `pr-seen.json` (the GitHub sync's record) daily at 03:30 into `~/.gr8r/backups/` (keeps 14 of each) and pushes them to a private backup repo.

## Ground rules

1. **Look before you write.** `gr8r list`, `gr8r show KEY`, `gr8r projects`, `gr8r priorities` first. Keys are `PROJECT-N` (`GR-12`, `PP-3`); lookups are case-insensitive.
2. **Back up before bulk or destructive work.** `ssh heimdal-ts 'systemctl --user start gr8r-backup; tail -2 ~/.gr8r/backup.log'`, then check that it shows a `backed up to` line from just now (the last line is usually `pushed off-site`; failures go to `~/.gr8r/backup.err.log` there). For one-off bulk jobs write a script with a dry run by default and `--apply` to write, test it against a throwaway server on a copy of the state (the Mac's hourly fallback `~/.gr8r/state.json` will do) (`GR8R_PORT=8799 GR8R_DATA=<copy> GR8R_TOKEN=<test> GR8R_ENV_FILE= node server/index.js`), then run it live.
3. **Archive is the default delete.** `gr8r rm KEY` archives and `gr8r restore KEY` brings it back. `--purge` is permanent and only works on something already archived. Ask the user before any purge.
4. **Moving a task to another project changes its key** (`GR-6` becomes `PP-1`); the old key stops working. Tell the user.
5. **Trust a write's own output, and check what it does not show.** A command that succeeds prints what the server saved; a refused one prints `error:` and exits 1. The one-line output of `add` and `set` leaves out most fields, so add `--json` when you need to see them all. Use `gr8r show KEY` or `gr8r list` after a timeout (the write may have landed) and after bulk jobs. Report what actually changed, not what you intended.
6. **Do not commit, push or open PRs unless asked.** Never use `--no-verify`, amend or force-push.
7. **Write as the agent.** Register yourself once (`gr8r agent add Claude`), then put `--as Claude` on every write (or export `GR8R_AGENT=Claude`), so comments and activity are logged to you and not to the owner. Without it your writes look like ShadowWalker's. In scripts and loops, export `GR8R_AGENT` rather than keeping `--as NAME` in a variable: zsh (the shell on the Mac) does not word-split `$VAR`, so `A="--as Claude"; gr8r set KEY $A` passes one argument and the CLI refuses it. Also end each write with `|| exit 1`, because `set -e` can be ignored when the agent's shell wraps the command.
8. **Keep comments short.** A progress or completion comment says what changed, how it was checked and what is left, in a few lines. Link the PR, commit or file instead of pasting diffs, logs or whole reports, and edit your last comment (`gr8r comment edit`) rather than adding another that repeats it. Comments are never pruned and the whole workspace travels on every sync, so a long comment costs every load and save from then on; agent comments are most of the state's growth.

## Commands

```
gr8r list [--status S] [--priority P] [--project KEY] [--cycle current|none|DATE] [--query TEXT] [--pr yes|no] [--archived]
gr8r show KEY
gr8r add TITLE [--project KEY] [--status S] [--priority P] [--assignee M] [--due DATE] [--start DATE] [--cycle current|DATE]
         [--label L ...] [--desc TEXT [--markdown]] [--estimate E] [--completed DATE] [--recur Daily|Weekly|"Every 2 weeks"|Monthly]
gr8r set KEY  [--title T] [--project KEY] [--status S] [--priority P] [--assignee M|none] [--due DATE|none] [--start DATE|none]
         [--cycle current|DATE|none] [--label L ... | --label none] [--desc TEXT [--markdown]] [--estimate E|none]
         [--completed DATE|none] [--recur ...|none]
gr8r done KEY                 # prints the next occurrence if the task repeats
gr8r rm KEY [--purge]        gr8r restore KEY
gr8r subtask add KEY TITLE    gr8r subtask done|reopen|rm KEY SUBTASK_ID
gr8r deps KEY                 gr8r dep add|rm KEY OTHER_KEY      # KEY waits for OTHER_KEY; a cycle is refused; deps also shows what KEY blocks
gr8r comments KEY             gr8r comment KEY TEXT [--at DATE]  gr8r comment edit KEY COMMENT_ID TEXT  gr8r comment rm KEY COMMENT_ID
gr8r pr link KEY URL          # records a github.com/OWNER/REPO/pull/N link as a "PR: URL" comment; repeating it is a no-op
gr8r attach KEY FILE [TEXT]   # uploads a png/jpeg/gif/webp (max 5 MB) and comments TEXT above ![FILE](/files/...)
gr8r file get URL [-o PATH]   # downloads an attached image (a /files/... path or URL from a comment); never overwrites
gr8r file prune [--apply]     # lists images nothing points to (7+ days old, in no backup); --apply deletes them
gr8r agent add NAME           gr8r agent list                    # agents are members with agent: true
gr8r runner [status]          gr8r runner pause|resume           # workspace-wide runner pause (also in Settings → Access & automations)
gr8r notify TEXT [--task KEY] [--snippet TEXT] [--type needs|comment|update|mention|assign] --as NAME
gr8r inbox [--unread]         gr8r inbox read|unread ID
gr8r projects [--archived]    gr8r project show|add|set|rm|restore ...   (rm --purge deletes for good)
gr8r project set KEY --repo OWNER/NAME   # link the project's GitHub repo (none unlinks); add takes --repo too
gr8r project set KEY --agent-pickup true|false  # project opt-in, also requires the runner's local allowlist
gr8r project set KEY --workspace work    # Personal (default) or Work; gr8r projects/list --workspace work narrow to one
gr8r priorities               gr8r priority add NAME --weight 1-99 [--id ID] | set ID | rm ID [--replace ID]
gr8r labels                   gr8r label add NAME [--color C] | set ID [--name N] [--color C] | rm ID
gr8r members                  gr8r member add EMAIL... [--role Admin|Member|Guest] [--team T]
gr8r member set ID|EMAIL [--name N] [--title T] [--role R] [--team T|none]      gr8r member rm ID|EMAIL
gr8r teams                    gr8r team add NAME [--desc TEXT] [--icon I] [--color C] [--member ID ...]
gr8r team set ID|NAME [... --member ID ... | --member none]                     gr8r team rm ID|NAME
gr8r milestones KEY           gr8r milestone add KEY NAME --date DATE   milestone set KEY NAME [--name N] [--date DATE]   milestone rm KEY NAME
```

Any command also takes `--as NAME` (an agent registered with `gr8r agent add`).

Add `--json` to any command for machine-readable output. Values:

- status: `backlog todo progress review done cancelled` (done and cancelled are the two closed states: neither is overdue, open or carried to the next cycle, and cancelled tasks are left out of project progress)
- priority: ids from `gr8r priorities` (default `urgent high medium low none`; the scale is editable, so check)
- project status: `planning active risk hold complete`; project colors: indigo blue violet teal rose amber green slate
- assignee: a member id, email or name (any case), stored as the id, e.g. `--assignee Codex` or `--assignee m1`; `--assignee none` unassigns
- dates: `YYYY-MM-DD`; `none` clears due, start, cycle, estimate, completed, recur, assignee
- cycles: weekly, named by the date of their first day. Open tasks left in a past cycle roll into the current one (`carried` counts how often, `past` lists where they were). The app does it while open and the server does it on the first API call after the week turns, so `--cycle current` is right with no tab open.
- new tasks start on the creation date and are due after their estimate, or two calendar days later when no recognized estimate is provided; dates have day precision, and explicit dates (`--due none` for no due date) take precedence
- New tasks default to the current week's cycle; `--cycle current` selects it explicitly, and `--cycle none` leaves a task outside a cycle (weeks start on the day set in the app's prefs)

## Behaviours worth knowing

- `--desc` is plain text by default (HTML-escaped; blank lines make paragraphs). Add `--markdown` to render headings, lists, bold/italic, code, quotes and links; raw HTML is always escaped. For multi-line text in zsh use `$'line one\n\nline two'`.
- Completing a repeating task that has a due date creates the next occurrence (due and start move forward by the repeat length).
- `--completed` only applies to done tasks. A task completed through `gr8r done` is stamped now.
- Deleting a priority level moves its tasks to `none` unless you pass `--replace ID`. `none` cannot be deleted or reweighted.
- A project's key cannot be changed once created.
- Comments are stored as written and the app renders them as markdown (bold, lists, code, links; raw HTML stays escaped), with `@Name` mentions highlighted. Editing one (`gr8r comment edit`, or the pencil on your own comment in the app) stamps `edited`, which the app and `gr8r comments` show as "edited". `--at` backdates one and keeps it out of the activity feed.
- Archived tasks and projects are hidden from `list` and `projects` unless you pass `--archived`.
- **Moved closed work.** When the server runs with `GR8R_CLOSED_DAYS`, tasks closed (done or cancelled) longer ago than that move, with their comments, out of the workspace into `closed.json`: `list` no longer shows them, `list --moved` does (with the usual filters), and `show KEY` and `comments KEY` still read them. Any write to one (`set`, `comment`, `done`, ...) brings it back into the workspace first; it moves out again later if it is still closed. Counts in the app still include them.
- **Agents and attribution.** `--as NAME` sends `X-Gr8r-Agent`; the server logs the write to that agent. An unknown name, or a human member, is refused with a 400 and nothing is written. It is attribution, not authentication: the one shared token still applies. Tasks an agent creates are assigned to that agent unless `--assignee` says otherwise. The first time an agent creates or changes a task in a project, or creates a project, it joins that project's members.
- **Inbox.** When an agent comments on or moves a task, the owner gets an Inbox item automatically (comments as `comment`, moves and completions as `update`). The owner's own writes and backdated (`--at`) comments raise nothing. Raise one by hand with `gr8r notify`. Use `--type needs` when you are blocked on ShadowWalker (a question, approval or review): it shows on the Inbox "Needs you" tab and lights the sidebar badge. `update` items do not light the badge. Read Inbox items are dropped after 30 days and activity after 90 (unread items and comments are kept), so do not rely on `gr8r inbox` or the activity feed for older history; the task's comments are the lasting record.
- **Images.** Attach screenshots with `gr8r attach KEY FILE "what it shows" --as Claude`. To read one, find the `![name](/files/<sha256>.<ext>)` in `gr8r comments KEY`, run `gr8r file get /files/... -o <scratch path>`, then open the file. Images live in `~/.gr8r/files/` beside the state, never in it; only png, jpeg, gif and webp are taken, by content. `gr8r file prune` lists images nothing points to any more and `--apply` deletes them; ask the user before applying, and back up first. The app shows them in comments and in descriptions set with `--desc ... --markdown` (a plain `--desc` keeps the markdown as text), and pasting or dropping an image into a comment box or the description uploads it.
- **PR links** live only as `PR: URL` comments (there is no links field). Only a comment that starts with `PR: ` and the URL counts, so a PR mentioned anywhere else in a comment is not the task's PR; use `gr8r pr link` to link one. The app's task drawer shows a PR icon for the newest one, and board cards, list rows and table rows show one coloured by its state (open, draft, merged, closed), which the server looks up on GitHub through the open `GET /api/prs` route (needs `GR8R_GITHUB_TOKEN` in `.env` for private repos). Every 5 minutes the server looks at recent PRs in each project's repo (`gr8r project set KEY --repo OWNER/NAME`): a PR naming a task of that project (its key in the title or branch, or after "Implements"/"Fixes"/"Closes" in the body) gets linked, opening it moves the task to Review, closing it unmerged raises an Inbox item, and once it merges a task in Review moves to Done. Only PRs by the repo's owner, members and collaborators do this; anyone else's PR is ignored, so link it by hand if it should count. These changes show as the GitHub agent (`agent-github`) in activity and the Inbox. So name the task key in the PR title, branch or an "Implements KEY-N" line and the status follows; for a project with no repo, link the PR and move the task to Review by hand.
- **Members and teams.** Roles you can give are `Admin`, `Member` and `Guest`; the owner keeps `Owner` and cannot be removed (409). Removing a member unassigns all their tasks and takes them off every project; ask the user first. A member is in at most one team: joining one leaves the old, and `team set --member ...` sets exactly who is in it. Deleting a team keeps its people and projects, teamless. None of this is logged in the activity feed (the app doesn't log it either).
- **Labels.** Check `gr8r labels` before labelling, and reuse a label that fits (case doesn't matter: `bug` is `Bug`). You may create a label when none fits and the same kind of task will keep coming up: `gr8r label add NAME --color C --as Claude`, a short Title Case noun (`Chore`, `Tech debt`), not a one-off or a project name. Mention new labels in your report. Renaming or deleting a label the user already has changes their workspace: ask first. `--label X` on `add`/`set` takes a label id; one that doesn't exist yet becomes a gray label, so create it first if it should have a colour. Colours: violet blue teal amber rose red green orange gray.
- **Estimates.** Give every task you create an estimate of the effort left, using only the app's picker values: `30m 1h 2h 4h 1d 2d 3d 5d 8d` (a day is a focused working day). Round up, and split anything bigger than `8d` into smaller tasks or subtasks. Re-estimate with `gr8r set KEY --estimate X --as Claude` when you learn the scope changed, and say so in your report. Leave estimates the user set alone unless asked. On a task you log after the fact (Done when created), record the effort it actually took. Estimates are a free-text field: the app shows and sorts them but does not total them yet.
- **Milestones** are `{ name, date }` on a project, named uniquely within it (ignoring case). They show on the project overview, the Timeline and the workspace Overview. Change them with the CLI or API, or in the app from the project overview's Milestones panel (Add, or click one to rename, re-date or delete it).
- **Links.** The app's Copy link gives `<the address you opened the app on>/#task/KEY` or `#project/key`, which open that task or project.
- The app's own work is tracked in project `GR8R` (named `gr8r`; it was Cairn with key `CRN` until 2026-10-24, so older PRs and commits say `CRN-N` where the task is now `GR8R-N`). Check `gr8r help` if a command or path has moved.

## HTTP API, when the CLI is not enough

Base `http://100.110.136.4:8787`, header `Authorization: Bearer <token>` on every `/api/` route except `/api/rev`, `/api/state`, `/api/prs` and `POST /api/files`. Add `X-Gr8r-Agent: <name or id>` to a write to attribute it to a registered agent. `/api/rev` and `/api/state` are open to the tailnet. Writes need `content-type: application/json`. The repo's `docs/api.md` lists every route; the main ones:

```
GET/POST   /api/tasks            GET/PATCH/DELETE /api/tasks/KEY   (DELETE ?purge=1; PATCH archived: false restores)
GET/POST   /api/tasks/KEY/comments   PATCH/DELETE /api/tasks/KEY/comments/ID
POST       /api/tasks/KEY/subtasks   PATCH/DELETE /api/tasks/KEY/subtasks/ID
GET/POST   /api/tasks/KEY/deps       DELETE /api/tasks/KEY/deps/OTHER_KEY
GET/POST   /api/projects         GET/PATCH/DELETE /api/projects/KEY
GET/POST   /api/priorities       PATCH/DELETE /api/priorities/ID   (DELETE ?replace=ID)
GET/POST   /api/agents           (POST: name)
GET/POST   /api/notifications    (GET ?unread=1; POST: text, optional task key, snippet, type)
PATCH      /api/notifications/ID (read: true|false)
GET/POST   /api/labels           PATCH/DELETE /api/labels/ID
POST       /api/files            (raw image body, content-type image/...; open, no token)   GET /files/NAME (open)
GET/DELETE /api/files/unreferenced  (DELETE removes what GET lists)
GET/POST   /api/members          PATCH/DELETE /api/members/ID_OR_EMAIL
GET/POST   /api/teams            PATCH/DELETE /api/teams/ID_OR_NAME
GET/POST   /api/projects/KEY/notes       (POST: title, optional body and HTTP(S) url; send X-Gr8r-Agent for attribution)
GET/POST   /api/projects/KEY/milestones   PATCH/DELETE /api/projects/KEY/milestones/NAME
```

Errors come back as `{ "error": "..." }` with a 400, 404, 409 or 401 status. A 409 on `/api/state` means a stale revision: another writer got there first.

## Troubleshooting

- `cannot reach http://...` : Tailscale is off, or the server is down. `tailscale status`, then `ssh heimdal-ts 'systemctl --user status gr8r-server'`.
- `unauthorized` / 401: the token is missing or wrong. The CLI reads the repo `.env`; check `GR8R_TOKEN` is set there and that no stale `GR8R_TOKEN` is exported in the shell (a shell value wins over the file).
- Restart: `ssh heimdal-ts 'systemctl --user restart gr8r-server'`. After changing app code, `git pull` and `bun run build` in heimdal's checkout first (see the deploy line in the repo's CLAUDE.md). Logs: `~/.gr8r/server.log` and `server.err.log` on heimdal.
- The browser app merges CLI and API writes into an open tab on its next save; it only asks to reload ("changed on another device") when the server keeps changing under it. A reload fixes it.
- A request that hangs is cut off by the CLI after 10 s (`GR8R_TIMEOUT_MS` to change).

## Runner service on Heimdal

The optional agent runner uses the `gr8r-runner.timer` systemd user timer and a separate checkout at `~/.local/share/gr8r-runner`. The service reads `~/.gr8r/runner/runner.env` (mode 600) and logs to the user journal (`journalctl --user -u gr8r-runner.service`). It publishes only to the repositories listed in `GR8R_RUNNER_GITHUB_REPO` (comma-separated); keep its fine-grained publishing token scoped to exactly those repositories and separate from the server's `GR8R_GITHUB_TOKEN`.

- To stop the runner taking work, for example at a usage limit, use `gr8r runner pause` (or the button in Settings → Access & automations) rather than systemd: it finishes and saves the stage it is on, claims nothing new, and continues from saved progress after `gr8r runner resume`. `gr8r runner` shows `pausing` until it has stopped and `paused` after.
- Start one tick with `systemctl --user start gr8r-runner.service`, or enable the one-minute schedule with `systemctl --user enable --now gr8r-runner.timer` once the pilot is configured.
- Pause scheduling (for a deploy) with `systemctl --user stop gr8r-runner.timer` and resume with `systemctl --user start gr8r-runner.timer`. Never pause with `disable`: the units are linked into the runner checkout, and `disable` deletes the link. If that happens, restore it with `systemctl --user enable --now ~/.local/share/gr8r-runner/runner/systemd/gr8r-runner.timer`. For rollback, keep the timer stopped, let the active tick finish or stop it and its workers with `systemctl --user stop gr8r-runner.service gr8r-runner.slice`, deploy the previous verified runner revision, then reload systemd. Keep the claim store and logs. See [docs/runner.md](../../docs/runner.md) for setup and verification.

## Working on the project itself

On the Mac, `cd /Users/shadowwalker/Documents/GitHub/task_manager`; `bun run test` (`bun test --isolate`), `bun run test:node` (the same tests under `node --test`; the server and CLI still run on Node), `bun run lint`, `bun run format:check`, `bun run build`. CI runs the same on every PR. Tests come first for behaviour changes. The live server runs from heimdal's own checkout and serves `dist/` straight from disk, so building there changes the live app immediately; building on the Mac does not. The server's own code only changes on restart. Flow used so far: branch, PR to `buluma/task_manager`, wait for CI, merge only when asked, then on heimdal `git pull` on `main`, `bun run build`, restart, and delete the branch.
