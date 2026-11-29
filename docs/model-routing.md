# Model routing

One policy decides which models work on a task, whether you assign the task by hand or the [runner](runner.md) picks it up. The route-to-model mapping is [`runner/routes.json`](../runner/routes.json). Change it by pull request, so the runner and anyone assigning by hand read the same file.

## Routes

- **Routine**: a scoped change with clear acceptance criteria and a targeted verification path, such as a failing test to write first or an exact reproduction.
- **Complex**: work that spans modules, needs difficult diagnosis, or changes persistence (the state file, sync, migrations) or compatibility (the API, CLI, config formats or stored data).
- **Needs you**: the acceptance criteria are missing or there is no usable way to verify the change. No model gets the task. Ask for the specific missing information: the runner raises one Needs you item from Claude, and by hand you comment on the task and leave it out of Todo.

When a task fits both routine and complex, it is complex. Record the route and a one-sentence reason with every decision.

## Mapping

Each route names a `review` model (Claude, which reviews the implementation) and an `implementation` model (Codex). Briefing always uses the runner's configured Claude model, `GR8R_RUNNER_CLAUDE_MODEL`.

| Route   | Review            | Implementation |
| ------- | ----------------- | -------------- |
| Routine | `claude-opus-5-5` | `gpt-6.2-sol`  |
| Complex | `claude-opus-5-5` | `gpt-6.2-sol`  |

Both routes use the same pair, chosen on 2026-11-29 (GR8R-179) from a shadow pilot on GR8R. That pilot covered 28 tasks, 19 routed routine and 9 complex. 17 of the 19 routine tasks and 7 of the 8 complex tasks that finished passed review the first time. The ninth complex task, GR8R-184, stopped at the runner's own limit of 64 inference requests per run, not because of the model. All 28 runs used this pair, so the pilot shows it works for both routes but doesn't compare it with the other candidates: `claude-sonnet-5-5` for review and `gpt-6.1-terra` for implementation. All four are served by Heimdal's CLIProxyAPI. Run a benchmark before changing the mapping, for example to cut cost or stay within usage limits. Keep this table in step with `runner/routes.json`.

## Assigning by hand

Pick the route with the rules above, then use the models the mapping gives that route. Put the route and reason in a comment on the task, for example `Route: complex. Changes how offline saves are merged. Review claude-opus-5-5, implementation gpt-6.2-sol.`

## In the runner

Each project's entry in `~/.gr8r/runner/config.json` has an optional `routing` mode, which is `off` when unset:

- `off`: the runner uses `GR8R_RUNNER_CLAUDE_MODEL` and `GR8R_RUNNER_CODEX_MODEL`, as before routing existed. A route in the brief is still recorded but not required.
- `shadow`: Claude's brief must include a route and reason, and the runner records the models the mapping would choose while still using the configured pair.
- `on`: the run uses the mapped models for its route.

Claude returns the route and reason in the same briefing call that writes the brief. A brief without a valid route stops the run with a Needs you item when routing is `shadow` or `on`. The runner saves the decision and the chosen models on the claim before implementation starts. Revisions, retries and a restart reuse the saved models, even if the mapping or the mode changes in the meantime. The runner reads `runner/routes.json` on every tick and stops the tick with an error if the file is invalid.

Each decision is logged as one line in the runner's journal (`journalctl --user -u gr8r-runner | grep routing`). A published PR has a **Models** section with the routing mode, the route and reason, and the models used, plus the proposal in shadow mode.

## Pilot

GR8R ran in shadow mode from 2026-11-29 and has had `"routing": "on"` since GR8R-179 closed. To pilot a change to the mapping, or routing for another project:

1. Set `"routing": "shadow"` for that project and let a small batch of tasks run.
2. Review the logged routes and reasons against the tasks and their outcomes.
3. Benchmark any new model on the same briefs and base commits before putting it in `runner/routes.json` and the table above.
4. Set `"routing": "on"` for that project.
