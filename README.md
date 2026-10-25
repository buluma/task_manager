# Gr8r Studio

A calm, structured project management workspace: home dashboard, inbox, my tasks, projects with board / list / table / calendar / timeline views, members, teams, activity and settings. Built with plain JavaScript ES modules and CSS, bundled by [Vite](https://vite.dev). There is no UI framework and no runtime dependency.

![Gr8r Studio home dashboard](docs/preview.png)

## Getting started

Requires [Bun](https://bun.sh) (`.bun-version` pins the version CI uses) for installs, scripts and tests, and Node.js 18 or newer (`.nvmrc` pins 22) for the server and CLI.

```bash
bun install
bun run dev        # http://localhost:5173 with hot reload
bun run build      # production build in dist/
bun run preview    # serve the production build locally
bun run test       # server, CLI and core unit tests (bun test)
bun run test:node  # the same tests under node --test
bun run lint       # ESLint
bun run format     # Prettier
```

## Docs

- [Architecture](docs/architecture.md): project structure, layers and conventions.
- [Personal server](docs/server.md): the sync server and its configuration.
- [CLI](docs/cli.md): every `gr8r` command, plus agents and the Inbox.
- [HTTP API](docs/api.md): every route.

## CI and deploy

Every push and pull request runs lint, the format check, the tests and a production build (`.github/workflows/ci.yml`). Nothing deploys automatically: the app runs from the [personal server](docs/server.md), which serves `dist/` from its own checkout. `vercel.json` is kept for a static deploy, where the app works from browser storage alone; no Vercel project is connected to this repo.
