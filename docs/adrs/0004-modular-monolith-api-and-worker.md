# ADR-0004: A modular monolith with separate api and worker processes

## Status
Accepted — 2026-12-02

## Context
TripSight does two very different kinds of work:

- short, read-only HTTP requests for the dashboard;
- long, CPU-heavy, transactional jobs: a backfill of about 180M rows, polling every 30 s, rollup rebuilds and reconciliation.

There is one developer, one database and a 12-week timebox. Microservices versus monolith is a standard system-design interview topic, so the choice has to be explainable either way.

## Decision
TripSight is one TypeScript codebase in an npm workspaces monorepo:
- `apps/api`, `apps/worker` and `apps/web`;
- shared `packages/contracts` and `packages/db`.

The backend runs as two processes from that codebase: `api` (NestJS HTTP) and `worker` (NestJS standalone, with BullMQ processors). Both use one PostgreSQL database and one Redis instance. The modules inside each process (archive, live, reconciliation, rollups, stats, admin) are kept apart by NestJS module boundaries, not by network boundaries.

## Alternatives Considered
- **One process doing both:** the simplest option, but a backfill chunk would compete with HTTP requests for the event loop and the CPU, and a crash in a job would take the API down.
- **Microservices (an ingestion service, a stats service, and so on):** independent deploys and scaling, but they bring distributed transactions or eventual consistency, several schemas or a shared database anyway, and much more operational work. There is no team boundary or load that would justify them.

## Consequences
Positive:
- One schema, migrated in one place (`packages/db`). Both processes always agree on the tables.
- Heavy jobs cannot slow down the API, and either process can restart without the other.
- One repository, one CI pipeline, one Compose file.

Negative / Risks:
- Both processes run on one VM, so the VM is a single point of failure.
- Module boundaries are a matter of convention, so the code can still reach across them. Reviews check that the `admin` module only enqueues jobs and that `stats` only reads.
- Scaling the processes separately would need more hosts. It is not needed at the current load.
