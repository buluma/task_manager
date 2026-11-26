# Gr8r runner

The runner reads `~/.gr8r/runner/config.json`. Create it with mode `600` and one entry per allowlisted Gr8r project:

```json
{
  "GR8R": {
    "repo": "buluma/task_manager",
    "clone": "https://github.com/buluma/task_manager.git",
    "base": "main",
    "test": "bun run test"
  }
}
```

Enable **Allow agent pickup** in the project settings or use `gr8r project set KEY --agent-pickup true`. The linked GitHub repository must match its allowlist entry. Mark individual tasks with the `agent-ready` label.

On Heimdal, with Runner and Codex registered as Gr8r agents (`gr8r agent add Runner`, `gr8r agent add Codex`) and `GR8R_URL` and `GR8R_TOKEN` configured, run one tick with `node runner/index.js`. The runner requires Linux with `/proc` and util-linux `flock` to serialize ticks. When idle, it ensures the label exists and posts one Needs you item for each candidate with a routing problem or missing dependency. A task is eligible when it is in Todo, unarchived, and every dependency is Done or Cancelled. Open dependencies wait silently. When an actionable blocker changes, the Inbox item shows the updated reason and becomes unread.

The runner saves the claim in `~/.gr8r/runner/claims.json` using the task's stable ID, then assigns the task to Codex, moves it to In Progress, and posts the run ID as Runner. An active claim holds the only slot. The runner records a pending stage before dispatching it. After interruption it waits for a worker whose PID, boot ID, and process start time still match or checks for saved evidence of stage completion. An unrecoverable stage marks the claim failed and posts one Needs you item, leaving the task In Progress.

To retry a failed task or reopen a finished task for pickup, move it to Todo and ensure it has the `agent-ready` label. The next eligible tick creates a fresh run ID.

This stage of the runner stops after preparing the claim. Agent execution and publishing are subsequent work.
