# ADR-0002: Poll GTFS-Realtime for live data

## Status
Accepted — 2026-12-02

## Context
Two free live sources exist for Dutch trains:

- **OVapi's GTFS-Realtime file** `trainUpdates.pb`. It is served over HTTP, refreshed about every 30 s, and supports ETag. A snapshot measured on 2026-12-02 was about 1.8 MB, with about 3.3k trips and about 50k stop updates.
- **NDOV's ZeroMQ push streams of NS InfoPlus messages** (DVS, DAS). They are best effort, allow one connection per consumer, and offer no replay.

TripSight needs live delays per stop, reliably enough to reconcile against the archive. It has one developer and a 12-week timebox.

## Decision
The worker polls `trainUpdates.pb` about every 30 seconds:
- It sends `If-None-Match`, accepts gzip, and sends a `User-Agent` that identifies TripSight.
- Exactly one poll runs at a time.
- Snapshots are decoded and mapped to (operating day, train number, station code) through the static GTFS feed, then upserted (ADR-0003).

The ZeroMQ stream is deferred.

## Alternatives Considered
- **ZeroMQ InfoPlus stream:** NS's own messages, pushed in real time, with more detail. It was rejected for now for four reasons:
  - it needs a persistent connection and reconnect handling;
  - it offers no replay after a disconnect, so gaps are silent;
  - it needs a native `zeromq` binding;
  - the format exists only in the Netherlands, so the skills do not carry over to UK feeds.

## Consequences
Positive:
- Stateless and simple: a missed poll is recovered by the next one, because each snapshot carries the full current state.
- GTFS-Realtime is the standard that TfL and the UK bus open data service also publish, so the code and the skills carry over.
- Conditional requests make an unchanged feed cheap and polite to poll.

Negative / Risks:
- The granularity is 30 seconds. A value that changes and changes back between two polls is never seen. Reconciliation measures how much this matters.
- The live data depends on a second download: the daily static GTFS (about 280 MB) is needed to map `trip_id` and `stop_id`. Mapping coverage is not measured yet (PRD OQ-1).
- Polling moves about 2.6 GB a day when the feed changes on every poll. That is acceptable on the VM's egress allowance.
