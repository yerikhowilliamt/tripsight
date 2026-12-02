# ADR-0006: BullMQ on Redis for job queues

## Status
Accepted — 2026-12-02

## Context
The worker runs several kinds of job:

- chunked archive loads that must retry and resume;
- a poll every 30 s that must never overlap with itself;
- daily static-GTFS loads;
- rollup rebuilds;
- monthly reconciliation.

The career roadmap names BullMQ for this phase. The production host is a self-managed VM (ADR-0007), so Redis costs nothing extra there. Managed free Redis tiers do not fit BullMQ's steady stream of commands; Upstash's own BullMQ documentation recommends a paid fixed plan.

## Decision
Jobs run on **BullMQ** with **Redis 7**, in the same Docker Compose stack:
- Redis runs with AOF persistence and `maxmemory-policy noeviction`.
- The live poll is a BullMQ job scheduler on its own queue with concurrency 1.
- PostgreSQL, not Redis, remains the source of truth for run progress (`ingestion_run`, `ingestion_run_chunk`).

## Alternatives Considered
- **pg-boss (a queue in PostgreSQL):** one datastore fewer, and a job can be enqueued in the same transaction as the data it relates to. It lost because the roadmap asks for BullMQ and Redis experience, BullMQ appears more often in job postings, and run progress is already safe in PostgreSQL, which removes pg-boss's main advantage here.
- **Cron in the worker (no queue):** the simplest option, but it has no retries, backoff, concurrency control or visible job state. All of these would have to be written by hand.

## Consequences
Positive:
- Retries with backoff, per-queue concurrency, scheduled jobs and a progress API come built in.
- Queue metrics (depth, failures, durations) are easy to export for observability.

Negative / Risks:
- A second datastore to run, persist and monitor on the VM.
- Losing Redis data loses queued jobs. Runs recover because their progress lives in PostgreSQL: unfinished runs are re-enqueued from `ingestion_run` at worker startup.
- Enqueueing is not in the same transaction as data writes. A crash between commit and enqueue can delay a follow-up job, such as a rollup after a run succeeds. Startup recovery has to cover this case.
