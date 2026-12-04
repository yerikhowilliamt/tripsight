# Architecture Decision Records — TripSight

The architecture decisions that shape TripSight: the choices that are expensive to reverse, or that the system's correctness depends on. Smaller decisions and configured values stay in the [System Design](../system-design.md) and do not get an ADR.

## Index

Add every new ADR as the last row.

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-dutch-rail-data-instead-of-nyc-taxi.md) | Dutch rail data (Rijden de Treinen archive + OVapi GTFS-RT) instead of NYC taxi data | Accepted — 2026-12-02 |
| [0002](0002-gtfs-realtime-polling-for-live-data.md) | Poll GTFS-Realtime for live data; ZeroMQ deferred | Accepted — 2026-12-02 |
| [0003](0003-observations-store-latest-state.md) | Observations store the latest state per stop, not raw snapshots | Accepted — 2026-12-02 |
| [0004](0004-modular-monolith-api-and-worker.md) | A modular monolith with separate api and worker processes | Accepted — 2026-12-02 |
| [0005](0005-kysely-and-sql-migrations-instead-of-prisma.md) | Kysely and SQL migrations instead of Prisma | Accepted — 2026-12-02 |
| [0006](0006-bullmq-for-job-queues.md) | BullMQ on Redis for job queues | Accepted — 2026-12-02 |
| [0007](0007-self-hosted-vm-with-docker-compose.md) | A self-hosted VM with Docker Compose instead of managed PaaS | Superseded by ADR-0009 — 2026-12-04 |
| [0008](0008-archive-is-authoritative-live-is-provisional.md) | The archive is authoritative; live data is provisional | Accepted — 2026-12-02 |
| [0009](0009-contabo-vps-first-oracle-later.md) | A Contabo VPS first, Oracle Always Free later | Accepted — 2026-12-04 |

## Conventions

- One file per decision: `NNNN-kebab-case-title.md`, numbered from `0001`, never reused.
- Status: `Proposed`, `Accepted`, `Rejected`, `Superseded by ADR-NNNN` or `Deprecated`, with a date.
- An accepted ADR is not edited. A change is a new ADR; the only edit to the old one is its status line.
- A proposed ADR is revised only at the project owner's request. A rejected one keeps its text and gets the status `Rejected`.
- Written with the `adr-writer` skill.

## Template

```markdown
# ADR-NNNN: <Short decision title>

## Status
Proposed | Accepted | Superseded by ADR-NNNN — YYYY-MM-DD

## Context
<The forces and constraints that led here>

## Decision
<What was decided>

## Alternatives Considered
<Genuine contenders only, each with the reason it lost>

## Consequences
<Positive, then negative and risks>
```
