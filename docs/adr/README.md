# Architecture decision records

Significant design decisions for GhostRider, in the format described in [ADR-001](./0001-record-architecture-decisions.md). Accepted ADRs aren't edited to change a decision; a new ADR supersedes them.

| ADR                                                      | Title                                                     | Status            |
| -------------------------------------------------------- | --------------------------------------------------------- | ----------------- |
| [001](./0001-record-architecture-decisions.md)           | Record architecture decisions                             | Accepted          |
| [002](./0002-all-typescript-monorepo.md)                 | All-TypeScript monorepo                                   | Accepted          |
| [003](./0003-ai-at-authoring-deterministic-replay.md)    | AI at authoring time, deterministic replay at run time    | Accepted          |
| [004](./0004-postgres-state-redis-bullmq-jobs.md)        | Postgres for state; Redis + BullMQ for jobs and schedules | Accepted          |
| [005](./0005-provisional-data-model-and-trace-format.md) | Data model and trace format are provisional until M1      | Superseded by 006 |
| [006](./0006-trace-format-v1.md)                         | Trace format v1                                           | Accepted          |
| [007](./0007-compiled-journey-format-v1.md)              | Compiled journey format v1 and replay rules               | Accepted          |
| [008](./0008-better-auth-database-sessions.md)           | Better Auth with sessions in Postgres                     | Accepted          |
