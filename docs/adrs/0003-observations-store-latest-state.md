# ADR-0003: Observations store the latest state per stop, not raw snapshots

## Status
Accepted — 2026-12-02

## Context
Each live snapshot holds about 50k stop updates (measured 2026-12-02). Storing every snapshot at one poll every 30 s would add about 144 million rows a day, roughly 70 times the whole archive's daily volume. The dashboard and reconciliation need the final, or latest known, delay of each stop, not the sequence of values it went through.

## Decision
Live data is stored in `observation`, with one row per (operating day, train number, station code). Each snapshot upserts these rows. An update applies only when the snapshot's feed timestamp is newer than the stored one. Each row keeps `first_seen_at`, `last_seen_at` and the `feed_timestamp` of its last change. Raw snapshots are not stored.

## Alternatives Considered
- **Store every snapshot (append-only):** full history of how delays developed and simple writes, but about 144M rows a day is far beyond the disk and the purpose.
- **Store only changed values (append-only change log):** much smaller than snapshots and keeps the history of each delay, but every reader must collapse the log to the latest value, and no feature needs that history.

## Consequences
Positive:
- About 65k rows a day, about the same as the archive, so live data and the archive can be joined row for row in reconciliation.
- Idempotent by construction: replaying a snapshot, or receiving one late, cannot overwrite newer data.

Negative / Risks:
- There is no record of how a delay developed. Questions such as "how early was the delay known?" cannot be answered. Adding that later means a new table and a new ADR.
- A bug in the upsert overwrites good data with no raw copy to rebuild from. The tests for the upsert guard are a hard requirement for this reason.
