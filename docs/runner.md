# Gr8r runner eligibility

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

With the Runner agent registered (`gr8r agent add Runner`) and `GR8R_URL` and `GR8R_TOKEN` configured, `node runner/index.js` ensures the label exists, posts a Needs you item for candidates with a routing problem or missing dependency, and prints the keys of eligible tasks as JSON. A task is eligible when it is in Todo, unarchived, and every dependency is Done or Cancelled. Open dependencies wait silently. If an actionable blocker changes, the same Inbox item shows the updated reason and becomes unread. This command checks eligibility only.
