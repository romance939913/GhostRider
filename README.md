# GhostRider

![CI](https://github.com/romance939913/GhostRider/actions/workflows/ci.yml/badge.svg)
![Status: in active development](https://img.shields.io/badge/status-in%20active%20development-orange)

**AI-authored synthetic monitoring for small teams.** Describe a critical user journey in plain English, like _"sign up with a new email and confirm the dashboard loads."_ An AI browser agent performs it once, and GhostRider compiles what it did into a deterministic Playwright script. That script replays on a schedule **with no AI in the loop**, and you get alerted, with a screenshot, the moment the journey breaks.

## How it works

AI is good at _figuring out_ how to do a task, and too slow, expensive and nondeterministic to run every few minutes. So GhostRider splits the work into two paths ([ADR-003](docs/adr/0003-ai-at-authoring-deterministic-replay.md)):

- **Authoring** (rare, uses AI): an agent records the journey once, and a compiler turns its trace into a Playwright script.
- **Replay** (every few minutes, **no AI**): a worker runs the compiled script, retries once on failure, then alerts.

The runner worker has no LLM credentials at all, so the replay path can't call a model even by accident.

```mermaid
flowchart LR
    user([User]) --> web["Web app<br/>Next.js"] --> api["API<br/>Fastify"]

    subgraph authoring["Authoring path · uses LLM · rare"]
        qrec[["record queue"]] --> rec["Recorder worker<br/>agent loop + compiler"]
    end

    subgraph replay["Replay path · no LLM · every N min"]
        qrun[["run queue"]] --> run["Runner worker<br/>Playwright replay"]
        run -- "failed after retry" --> qalert[["alert queue"]] --> notif["Notifier worker"]
    end

    api -- "new recording" --> qrec
    api -- "run now / schedules" --> qrun

    rec -- "a11y tree, tool calls" --> llm{{"LLM provider"}}
    rec -- "drives Chromium" --> site{{"Target website"}}
    run -- "drives Chromium" --> site
    notif --> out{{"Slack / email"}}

    api --> pg[("Postgres")]
    rec --> pg
    run --> pg
    rec --> s3[("S3<br/>screenshots, traces")]
    run --> s3

    classDef ai fill:#f3e8ff,stroke:#7c3aed,color:#3b0764
    classDef replayc fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
    class rec,qrec,llm ai
    class run,qrun,qalert,notif replayc
```

<sub>Purple = authoring path (calls the LLM). Blue = replay path (never calls the LLM). Queues live in Redis and are managed by BullMQ.</sub>

See [architecture.md](docs/architecture.md) for the components, job flow and sequence diagrams.

## The recording agent

The agent ([`packages/agent`](packages/agent/src)) records a journey one step at a time:

1. **Observe:** take the page's accessibility tree (ARIA snapshot), wait until it stops changing, redact secrets and password values, and compact it to a size budget without dropping anything clickable.
2. **Decide:** send the goal, the steps so far and the page to the model, which must answer with exactly one tool call (`navigate`, `click`, `select`, `type`, `assert` or `done`), validated against the trace schema.
3. **Act:** run it with Playwright. Elements are found by ARIA role and accessible name, the same selector the compiled script will use. Failures come back as error codes the model can read and recover from.
4. **Record:** append the step to the trace, then repeat until `done`, with limits on steps and spend.

Two rules keep recordings honest: the model never sees a secret (only `{{secrets.name}}` placeholders), and a recording can only succeed after an assert has passed. The trace format is locked in [ADR-006](docs/adr/0006-trace-format-v1.md).

**Measured on an [eval set](packages/agent/src/evals/journeys.ts)** of 8 journeys on public test sites, including one that must fail: **8/8 passing at $0.20 for the full set**, every success proven by an assert that matches the goal, up from 7/8 at $0.64 before the M1 fixes (reports in [`packages/agent/eval-results`](packages/agent/eval-results)).

```bash
# record a journey (needs ANTHROPIC_API_KEY in .env); the trace is saved to traces/
pnpm --filter @ghostrider/agent record --url https://www.saucedemo.com \
  --goal "Log in as standard_user and confirm the Products page loads" \
  --secret password=secret_sauce --headed

# run the eval set (calls the real model, never runs in CI)
pnpm --filter @ghostrider/agent eval
```

## From recording to check

The compiler ([`packages/compiler`](packages/compiler/src)) turns a succeeded recording into the steps a replay runs, plus the same journey as a Playwright test you can read and run without GhostRider ([example](packages/compiler/examples/saucedemo-checkout.ts)). Tests run both against working and deliberately broken pages and check that they pass, or fail at the same step.

```bash
pnpm --filter @ghostrider/compiler compile traces/<id>.json
pnpm --filter @ghostrider/replay replay traces/<id>.compiled.json --repeat 10 --secret password=secret_sauce

# the same journey as a plain Playwright test
SECRET_PASSWORD=secret_sauce pnpm exec playwright test <id>

# M2's bar: every eval recording replays 10× in a row, with no API key in the process
pnpm --filter @ghostrider/agent eval:replay
```

Compiled steps also check what the recording showed beyond the page: a step that led to a new page must do so again, and requests that saved something (`POST /api/signup → 201`) must succeed again. `{{run.id}}` gives each run fresh values, such as a new signup email. The format and its rules are locked in [ADR-007](docs/adr/0007-compiled-journey-format-v1.md); replay results are in [`packages/agent/eval-results`](packages/agent/eval-results) (`replay-*.md`).

## Status

| Milestone | What it delivers                                                         | Status  |
| --------- | ------------------------------------------------------------------------ | ------- |
| **M0**    | Design docs, ADRs, monorepo, Docker Compose stack, CI                    | ✅ Done |
| **M1**    | Agent spike: English goal → agent drives Playwright → step trace         | ✅ Done |
| **M2**    | Compiler: trace → deterministic Playwright script                        | ✅ Done |
| **M3**    | Platform core: auth, journeys, BullMQ queues and schedules, workers      | 🚧 Now  |
| **M4**    | Slack and email alerts, run history, step replay viewer                  |         |
| **M5**    | Hardening and launch: domain verification, encrypted credentials, deploy |         |
| **M6–M7** | AI diagnosis and repair of failed runs; model evals                      |         |
| **M8**    | Launch to real users; public cost and reliability metrics                |         |

## Tech stack

- **Language:** TypeScript 7 everywhere ([ADR-002](docs/adr/0002-all-typescript-monorepo.md)), in a pnpm + Turborepo monorepo
- **Web:** Next.js 16 (App Router, React 19)
- **API:** Fastify 5, Drizzle ORM, Zod 4 contracts shared through `packages/shared`
- **Auth:** Better Auth, with sessions in Postgres ([ADR-008](docs/adr/0008-better-auth-database-sessions.md))
- **Data:** Postgres 18 for all state; Redis 8 + BullMQ for queues and schedules ([ADR-004](docs/adr/0004-postgres-state-redis-bullmq-jobs.md))
- **Browser automation:** Playwright
- **Tooling:** Biome, Vitest, Docker (multi-stage builds), GitHub Actions

## Getting started

### Run everything in containers

Needs only [Docker](https://www.docker.com/) with Docker Compose.

```bash
git clone https://github.com/romance939913/GhostRider.git
cd GhostRider
docker compose up --build
```

Compose starts Postgres and Redis, runs database migrations as a one-shot `migrate` service, then starts the API and the web app. Open [localhost:3000](http://localhost:3000) to see the stack's health, or check the API directly:

```bash
curl -i localhost:4000/health
# HTTP/1.1 200 OK
# {"status":"ok","checks":{"postgres":"ok","redis":"ok"},...}
```

If Postgres or Redis is down, `/health` returns `503` and names the dependency that failed.

### Develop locally

Prerequisites: [Node.js](https://nodejs.org/) 26 (see `.nvmrc`), [pnpm](https://pnpm.io/) 12 (`npm install -g pnpm`) and Docker.

```bash
nvm use                                   # switches to Node 26
pnpm install
cp .env.example .env                      # local defaults work as-is

docker compose up -d postgres redis       # infrastructure only
pnpm --filter @ghostrider/db db:migrate
pnpm dev                                  # API on :4000, web on :3000, with hot reload
```

`pnpm dev` builds the shared packages first, then runs the API and web app together. Use `pnpm dev:api` or `pnpm dev:web` to run just one.

### Try the API

Until the dashboard exists, a recording made with the CLI can be loaded into the API with `curl` and [`jq`](https://jqlang.org/):

```bash
api() { curl -s -b /tmp/gr -c /tmp/gr -H 'content-type: application/json' -H 'origin: http://localhost:3000' "$@"; }

api localhost:3000/api/auth/sign-up/email -d '{"name":"Ada","email":"ada@example.com","password":"correct horse"}'

# a journey with the recording's start URL and goal, then the recording itself
id=$(jq '{name: "Login", startUrl, goal}' traces/<id>.json | api localhost:3000/api/journeys -d @- | jq -r .id)
api localhost:3000/api/journeys/$id/recordings/import --data-binary @traces/<id>.json | jq
```

| Endpoint                                   | What it does                                   |
| ------------------------------------------ | ---------------------------------------------- |
| `GET /api/journeys`                        | Your journeys, newest first                    |
| `POST /api/journeys`                       | Create a draft from a start URL and a goal     |
| `GET /api/journeys/:id`                    | One journey, with the steps and script it runs |
| `PATCH /api/journeys/:id`                  | Change its name or interval                    |
| `POST /api/journeys/:id/archive`           | Hide it, keeping its history                   |
| `POST /api/journeys/:id/recordings/import` | Compile a CLI recording into its next version  |

### Useful commands

| Command                     | What it does                                                |
| --------------------------- | ----------------------------------------------------------- |
| `pnpm dev`                  | Run the API and web app with hot reload                     |
| `pnpm dev:api` / `dev:web`  | Run one of them                                             |
| `pnpm build`                | Build every package (cached by Turborepo)                   |
| `pnpm test`                 | Run all tests (Vitest); needs `postgres` from Compose up    |
| `pnpm typecheck`            | Type-check every package                                    |
| `pnpm lint`                 | Lint and check formatting (Biome)                           |
| `pnpm format`               | Fix formatting automatically                                |
| `docker compose up --build` | Build and run the full stack in containers                  |
| `docker compose down`       | Stop the stack (add `-v` to delete Postgres and Redis data) |

Every push and pull request runs CI: lint, typecheck, tests and build, plus a smoke test that boots the full Compose stack and checks `/health` and the web page.

## Repository layout

```
apps/
  api/              Fastify API (auth and journeys so far)
  web/              Next.js app (health page so far)
packages/
  agent/            Recording agent: observe, decide, act, record; evals
  browser/          Playwright code that recording and replay share
  compiler/         Turns a recorded trace into a replayable journey
  replay/           Replays a compiled journey, with no LLM
  shared/           Zod schemas shared across apps, including the trace format
  db/               Drizzle schema, migrations and migration runner
docs/               Product spec, architecture, data model, ADRs
Dockerfile          Multi-stage build with api, web and migrate targets
.github/workflows/  CI
```

## Design docs

- [v1 product spec](docs/v1-product-spec.md): what v1 does, and deliberately doesn't do
- [Architecture](docs/architecture.md): system diagram, components, job flow, security boundaries
- [Data model](docs/data-model.md): tables, retention and screenshot storage
- [Architecture decision records](docs/adr/):
  - [ADR-001](docs/adr/0001-record-architecture-decisions.md): Record architecture decisions
  - [ADR-002](docs/adr/0002-all-typescript-monorepo.md): All-TypeScript monorepo
  - [ADR-003](docs/adr/0003-ai-at-authoring-deterministic-replay.md): AI at authoring time, deterministic replay at run time
  - [ADR-004](docs/adr/0004-postgres-state-redis-bullmq-jobs.md): Postgres for state; Redis + BullMQ for jobs and schedules
  - [ADR-005](docs/adr/0005-provisional-data-model-and-trace-format.md): Data model and trace format are provisional until M1 (superseded)
  - [ADR-006](docs/adr/0006-trace-format-v1.md): Trace format v1
  - [ADR-007](docs/adr/0007-compiled-journey-format-v1.md): Compiled journey format v1 and replay rules
  - [ADR-008](docs/adr/0008-better-auth-database-sessions.md): Better Auth with sessions in Postgres

## How it compares

_Placeholder: the other rows get filled in after a proper comparison (M8)._

|                                | Authoring                              | AI at run time                    | Self-healing                   | Built for                      |
| ------------------------------ | -------------------------------------- | --------------------------------- | ------------------------------ | ------------------------------ |
| **GhostRider**                 | Plain English, recorded by an AI agent | None; compiled Playwright replays | Planned (M6), always disclosed | Small teams, production        |
| Ghost Inspector                | _TBD_                                  | _TBD_                             | _TBD_                          | _TBD_                          |
| Checkly                        | _TBD_                                  | _TBD_                             | _TBD_                          | _TBD_                          |
| Datadog Synthetic Monitoring   | _TBD_                                  | _TBD_                             | _TBD_                          | _TBD_                          |
| Hand-written Playwright + cron | Code                                   | None                              | None                           | Teams with time to maintain it |
