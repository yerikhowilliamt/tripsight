# ADR-0001: Dutch rail data instead of NYC taxi data

## Status
Accepted — 2026-12-02

## Context
The author's career roadmap defines Project 3 as an upgrade of an earlier NYC Yellow Taxi analytics dashboard, adding BullMQ background jobs and PostGIS query optimisation on a large dataset. While TripSight was being scoped (2026-12-02), these facts came to light:

- **NYC taxi data has no live feed.** The NYC TLC's official Parquet files, including those from 2015, carry only taxi-zone IDs, no coordinates. Point coordinates exist only in the frozen Socrata datasets from 2009 to 2015, which the old project already used.
- **The target job market is the UK first, then the Netherlands.** Neither taxi option has a live feed or any link to those markets.
- **The Dutch rail archive is large.** Rijden de Treinen publishes every Dutch train service and stop with its delays since 2019: about 2 million stops a month, CSV, CC BY 4.0.
- **Dutch rail has a live feed.** OVapi publishes GTFS-Realtime train updates, refreshed about every 30 s, with no key needed (CC0 source data).
- **UK rail feeds were not dependable enough to build on.** Network Rail's open feeds cap access at 1,000 users and were partway through a migration. Their historical API reaches back about one year.
- **Two other candidates were ruled out.** Uber Movement has shut down. OpenSky (flights) is limited to non-commercial research use, and its history requires an application.

## Decision
TripSight analyses Dutch rail punctuality. It uses the Rijden de Treinen archive (2019 onward) for history and the OVapi GTFS-Realtime feed for live data. The NYC taxi data is not used. UK rail stays a deferred candidate milestone, conditional on getting access to the feeds.

## Alternatives Considered
- **NYC TLC Yellow/HVFHV Parquet (zone IDs):** a very large volume (about 22M ride-hail trips a month), but no live feed, a light PostGIS role, and the same domain as the abandoned project.
- **Socrata 2009–2015 taxi data with coordinates:** strong PostGIS use on points, but the data is frozen, so ingestion is a single backfill. It is also the same source as the old project, and full of (0,0) coordinates.
- **UK rail (TRUST/Darwin/HSP):** the best fit for the UK market, but access is capped, the feeds were mid-migration with reported outages, and the history is short. That is too much risk for a 12-week timebox.
- **TfL cycle hire with BikePoint polling:** London and openly licensed, but the history lags about six months, and the live part only counts docks, which makes for a thin engineering story.

## Consequences
Positive:
- History and a live feed from one domain make three engineering stories possible: an idempotent backfill, reliable live capture, and monthly reconciliation of live data against the official archive.
- Open licences allow a public demo, with attribution.
- Train punctuality is a problem that recruiters in the UK and the Netherlands understand without explanation.
- GTFS-Realtime skills carry over to UK feeds later.

Negative / Risks:
- PostGIS gets a smaller role than the roadmap described: station points and map queries, with no large spatial joins. The roadmap's "PostGIS on a large dataset" line is met only partly. The large-dataset work moves to plain PostgreSQL: partitioning, indexes and rollups.
- The live feed has no SLA, and the archive could stop being published. Both are outside the project's control.
- The roadmap and this project now differ. The roadmap note should be updated by hand.
