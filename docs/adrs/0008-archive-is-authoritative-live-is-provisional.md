# ADR-0008: The archive is authoritative; live data is provisional

## Status
Accepted — 2026-12-02

## Context
TripSight has two sources for the same facts:
- the official archive, which is complete but about one month late;
- its own live capture, which is current but polled every 30 s from a feed without an SLA.

They will disagree: the capture misses stops during outages, rounds seconds to minutes, and may record the final delay differently. The dashboard needs one rule that decides which number a visitor sees, and when.

## Decision
- **The archive is authoritative.** For any operating day the archive covers, every statistic comes from the archive.
- **Live data is provisional.** For days the archive does not cover yet, statistics come from Observations. They are stored with `source = 'live'` and labelled *provisional* on the dashboard.
- **The switch.** When an archive month has been ingested, the rollups for its days are rebuilt from the archive, which replaces the live rows. Reconciliation then runs for that month.
- **Reconciliation never changes data.** It compares the two sources and reports four categories: matched, missing in live, missing in archive, and a delay mismatch of more than 1 minute.

## Alternatives Considered
- **Archive only:** the simplest option and always correct, but the dashboard would be a month behind, and the live capture would have no role in the product.
- **Live only:** always current, but incomplete during outages, with no external check, so the figures could not be trusted.
- **Merge the sources stop by stop** (live where present, archive otherwise): more coverage, but every figure would mix two methods of measurement, and it is no longer clear what any number means.

## Consequences
Positive:
- Every figure has a single, stated source. Provisional figures are labelled.
- Reconciliation becomes a measurable quality check on TripSight's own pipeline. It is one of the project's main engineering stories.

Negative / Risks:
- Recent figures change when the archive arrives. Visitors may see a month's on-time percentage move. The provisional label and the reconciliation page explain why.
- Rollups need a `source` column and a rebuild path when a month switches from live to archive.
- If the archive stops being published, provisional data becomes the only data for new months. The dashboard then has to say so instead of quietly treating live data as final.
