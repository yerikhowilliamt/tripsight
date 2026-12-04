# PRD: TripSight

**Version:** 1.3 · **Date:** 2026-12-04 · **Status:** Approved (v1.3, 2026-12-04)

## 1. Overview

TripSight is a public, read-only analytics dashboard for the punctuality of Dutch rail services. It loads the full public train archive since 2019 (about 180 million stops), captures the live GTFS-Realtime feed itself, and reconciles what it captured against the official archive every month. It is a portfolio project: it exists to show, with measured evidence, that its author can build reliable data pipelines and fast queries over a large dataset.

## 2. Problem Statement

Dutch train delay data is open, but it is spread over two kinds of sources that do not meet:

- **The archive** ([Rijden de Treinen](https://www.rijdendetreinen.nl/en/open-data)) is complete and trustworthy, but it is published as large CSV files about a month late. It cannot say anything about this week.
- **The live feed** ([OVapi GTFS-Realtime](https://gtfs.ovapi.nl/nl/)) is current, but it is a 30-second snapshot keyed by GTFS IDs, with no history and no guarantee of completeness.

Someone who wants to know "how punctual is this station, this operator, this hour of the week, and is it getting worse?" has to download gigabytes, join the station and train identifiers by hand, and guess how much of the live data can be trusted.

For the author, the problem is a portfolio one. Two earlier projects (Kasync, Workaholyx) already show CRUD, authentication and real-time features. Recruiters in the UK and the Netherlands screen for evidence of systems work: pipelines that survive failure, queries that stay fast at scale, and decisions explained with their trade-offs. TripSight has to supply that evidence.

## 3. Goals

- **G1.** Load the full archive from January 2019 onward idempotently and resumably: a failed or repeated load never duplicates or loses a stop.
- **G2.** Capture the live feed continuously and keep the latest state of every stop it reports.
- **G3.** Each month, once the archive month is published, reconcile the captured live data against it and publish the result.
- **G4.** Serve the dashboard's queries fast over the full dataset, and record each optimisation with before/after measurements in the README.
- **G5.** Make the system's health visible: structured logs, metrics, and one monitoring dashboard covering ingestion, the live feed and query latency.
- **G6.** Be live on a public URL by **2027-02-28**.

## 4. Non-Goals

- User accounts, saved views, personalisation.
- Journey planning or route search.
- Notifications or alerts to end users.
- A mobile app.
- Delay prediction or any machine learning.
- Buses, trams and metros (the KV6 vehicle feed).
- UK rail data (Network Rail, Darwin). This is a deferred candidate milestone after launch, only if feed access is granted.
- The NS InfoPlus ZeroMQ stream.
- Estimated train positions interpolated along the route (deferred stretch goal, see FR-9).
- Correcting suspicious source data. TripSight flags it and never edits it.

## 5. Users & Use Cases

**Primary user: a curious visitor.** This is a recruiter, a hiring engineer, or anyone interested in Dutch rail. There is no login.

- As a visitor, I want the network's punctuality and cancellation trend since 2019, so that I can see whether service is getting better or worse.
- As a visitor, I want a station's punctuality by hour of the week, so that I know when delays are likely there.
- As a visitor, I want to compare operators (NS, Arriva, Keolis, ...) on the same measures, so that I can see who runs on time.
- As a visitor, I want to see what is happening right now, station by station, so that the dashboard is not only history.
- As a visitor, I want to see how well the live capture matched the official archive, so that I know how far to trust the recent, provisional figures.

**Secondary user: the operator of the system (the author).** Access is protected by an admin token.

- As the operator, I want to start, watch and retry ingestion runs, so that I can backfill and recover without touching the database by hand.

## 6. Requirements

### Functional Requirements

Terms in *italics* are defined in [glossary.md](glossary.md).

**Ingestion**

1. **FR-1 Archive ingestion.**
   - The system must load the archive of *Services* and *Stops* from yearly files (2019–2022) and monthly files (2023 onward), the station list, and the *Disruption* archive.
   - Each file is one *Ingestion Run* of its own, split into chunks, with a recorded status.
   - Loading the same file twice must leave exactly one copy of each stop.
   - A run that stops partway must resume from its last completed chunk.
2. **FR-2 Live capture.**
   - The system must poll the GTFS-Realtime `trainUpdates` feed about every 30 seconds.
   - It must send `If-None-Match`, accept gzip, and identify itself in the `User-Agent`, as the feed's terms require.
   - It must upsert the latest state of each stop as an *Observation*, keyed by (*operating day*, train number, station code).
   - Missing a poll, or receiving the same snapshot twice, must not corrupt an Observation.
3. **FR-3 Reference data.**
   - The system must ingest the daily static GTFS feed, rail operators only.
   - From it, the system must map GTFS `trip_id` to a train number (`trip_short_name`) and GTFS `stop_id` to a station code (`zone_id` `IFF:<code>`), so that live data and the archive share one key.
   - Live entries that cannot be mapped must be counted and reported, not dropped silently.
4. **FR-4 Data quality.**
   - Rows that break a written data-quality rule must be stored with a *Data Quality Flag* naming the rule, and excluded from statistics. One example is an arrival delay of 1440 minutes or more, an artefact of trains that cross midnight.
   - Every flagged row must be counted in a data-quality report.

**Reconciliation**

5. **FR-5 Reconciliation.** After an archive month is ingested, the system must compare that month's Observations with the *Archive Records*. It must classify every (operating day, train number, station code) key as one of:
   - *matched*,
   - *missing in live*,
   - *missing in archive*,
   - *delay mismatch*, when the absolute delay difference is more than 1 minute.

   The result must be stored and shown on the reconciliation page.

**Dashboard (public, read-only)**

6. **FR-6 Network overview.**
   - On-time percentage, average delay and cancellation rate per day and per month since 2019, for stations in the Netherlands only.
   - A *Stop* is **on time** when its arrival delay is under 5 minutes. At a service's first stop, which has no arrival, the departure delay is used.
   - Cancelled stops count as not on time and are excluded from average delay.
7. **FR-7 Station page.**
   - The station's on-time percentage, average delay and cancellations over a chosen period.
   - A heatmap of hour of day × day of week.
8. **FR-8 Operator comparison.** The same measures as FR-6, side by side per *Operator*, over a chosen period.
9. **FR-9 Live map.**
   - A map of stations coloured by the average live departure delay over the past 30 minutes and the next 30 minutes.
   - A network-wide list of the trains currently running. Each entry shows the train number, the *Operator*, the origin and destination, the planned departure and expected arrival, the current delay or the cancellation, and how far along its route the train is (its last passed stop).
     - The list can be filtered to all, delayed or cancelled trains, and searched by train number or station.
     - Selecting a station narrows the list to the trains that call there.
   - Selecting a train opens a route progress panel:
     - its stops in order, each marked as passed (with the actual time), next, upcoming (with the expected time and delay) or destination;
     - its route highlighted on the map;
     - the age of the feed snapshot it comes from.
   - Everything on the live map is provisional (FR-11).
   - Estimated train positions between stations are out of scope for the MVP. A train is shown only by its last passed and next stop.
10. **FR-10 Disruption timeline.**
    - Disruptions from the archive (cause, cause group, stations, duration), shown against delay spikes over the same period.
    - First to be cut if the timeline is at risk.
11. **FR-11 Provisional data.**
    - For dates the archive does not cover yet, statistics come from Observations and must be labelled *provisional*.
    - Once the archive month is ingested, that month's statistics must switch to the archive.
12. **FR-12 Reconciliation page.** The reconciliation result per month: counts per category, the match rate, and the stations with the most mismatches.
13. **FR-13 Attribution.** Every page must credit Rijden de Treinen (CC BY 4.0) and OVapi/NDOV as the data sources.

**Operations**

14. **FR-14 Admin.**
    - Endpoints protected by an admin token to start an ingestion run, list runs with their status and progress, and retry a failed run.
    - No other endpoint changes data.

### Non-Functional Requirements

Targets marked *(initial)* are first estimates. They are validated, and revised through a documented revision if needed, in the first milestone that measures them.

- **NFR-1 Query latency.** Dashboard API endpoints answer at p95 under 500 ms on the production dataset, measured at the API. *(initial)*
- **NFR-2 Live freshness.** An Observation is stored within 2 minutes of the feed snapshot that carried it. Feed staleness (the age of the newest snapshot) is a metric. *(initial)*
- **NFR-3 Ingestion throughput.** One monthly archive file (about 2 million stops) loads in under 10 minutes on the production VM. *(initial)*
- **NFR-4 Correctness evidence.** Every guarantee about the database (idempotency, upsert behaviour, constraints, partition routing) is proven by tests against a real PostgreSQL + PostGIS instance, never mocks.
- **NFR-5 Observability.**
  - Logs are structured JSON with a correlation ID per run or job.
  - Metrics cover queue depth, job duration and failures, feed staleness, unmapped live entries, and API latency.
  - One Grafana dashboard shows them.
- **NFR-6 Security.**
  - The public API is read-only.
  - The admin token is a secret that never appears in the repository or in logs.
  - Every query takes its inputs as bound parameters.
  - Rate limits and CORS settings are stated in the System Design.
- **NFR-7 Cost.** The running system costs at most about EUR 10 per month plus the domain's yearly fee, and only the domain's fee if the stack moves to Oracle Always Free.
- **NFR-8 Reproducibility.** One command brings the full stack up locally, and a reviewer can load a sample month by following `guide.md`.
- **NFR-9 Source etiquette.**
  - The live poller never polls more often than about every 30 seconds.
  - Archive files are downloaded once each and then cached.

## 7. Success Metrics

- Live on a public URL by 2027-02-28, with CI passing on the main branch.
- The full archive since January 2019 loaded in production.
- At least one complete month reconciled, with its match rate published. The target match rate is decided after the first reconciled month. Until then it is an open question (OQ-3).
- At least three query optimisations documented in the README, each with before/after timings and `EXPLAIN ANALYZE` evidence.
- Every ADR accepted, superseded or rejected. None left Proposed at launch.
- A qualitative signal, taken from the roadmap: the author can explain TripSight and defend its main trade-offs in English, in two minutes, without notes.

## 8. Assumptions & Open Questions

**Assumptions**

- **A-1.** Archive and live data share the key (operating day, train number, station code) through GTFS `trip_short_name` and `zone_id`. Verified on sample rows only (2026-12-02).
- **A-2.** The archive keeps being published monthly, about one month late, as it was through October 2026.
- **A-3.** The OVapi feed stays available on a best-effort basis. It has no SLA, so gaps are expected; reconciliation exists to measure them.
- **A-4.** The first host, a Contabo Cloud VPS 20 (about 6 vCPU, 12 GB RAM, 100 GB disk; checked at purchase), is enough for the live capture. Whether it holds the full dataset is decided before the archive backfill. The later target is the Oracle Always Free VM (2 OCPU, 12 GB RAM, 200 GB disk), running the same Docker Compose stack (ADR-0009).

**Open questions**

- **OQ-1.** What share of live trips and stops map to a train number and station code? **Answered 2026-12-04** by the [mapping spike](spikes/oq1-mapping-coverage.md): about 98.70% of stop updates map to the full key (bounds 84.10% to 98.70%), and the project owner decided to go ahead.
- **OQ-2.** Does the 5-minute threshold match the official NS punctuality KPI? Verify and cite the source on the dashboard. If it differs, keep 5 minutes and explain why on the page.
- **OQ-3.** What match rate counts as good for reconciliation? Decided after the first reconciled month.
- **OQ-4.** How often does the 1440-minute artefact occur, and which other data-quality rules does the archive need? Measured during the first archive load.
- **OQ-5.** Does the move to Oracle Always Free succeed (the sign-up and Ampere capacity)? Until it does, production stays on the Contabo VPS. After the move: does a light polling workload keep the Oracle VM above Oracle's idle-reclaim thresholds? A reclaim means moving back to a paid VPS.

## 9. Risks & Trade-offs

- **Unmanaged feed.** The live feed has no SLA. A long outage leaves holes in the Observations. This is accepted: the archive stays authoritative, and the reconciliation page shows the holes instead of hiding them.
- **Self-hosted operations.** Running PostgreSQL, Redis and the apps on one VM costs little (NFR-7) but makes the author responsible for backups, patches and TLS. The VM is also a single point of failure. This is acceptable for a portfolio project, and it is evidence of operations skills. ADR-0007 and ADR-0009 record the decision.
- **Volume against timeline.** Backfilling about 180 million rows and tuning queries can take longer than planned. The scope cut order is: FR-10 first, then the live map's train list and route progress panel (FR-9 falls back to station delays only), then shortening the backfill to 2023 onward. The pipelines and reconciliation are never cut.
- **Deviation from the roadmap.** The roadmap names NYC Yellow Taxi data. Dutch rail was chosen because it offers a live feed and fits the UK and NL job markets. PostGIS gets a smaller role (station geometry and regional aggregation) than the roadmap implied. ADR-0001 records the decision.
- **Data licence.** CC BY 4.0 requires attribution on every page (FR-13). OVapi requires that TripSight never presents itself as a transit agency.
- **Single author.** All review is done by independent review agents, not people. The workflow compensates with fresh-context reviews, and the blind-spot audit runs on a different model from the one that built the code.

## Change notes

- **v1.3 (2026-12-04):** NFR-7 counts the domain's yearly fee. The success metric on ADRs covers every ADR instead of ADR-0001 to ADR-0008. Approved by the project owner.
- **v1.2 (2026-12-04):** production starts on a Contabo VPS paid with PayPal, because Oracle's sign-up refuses virtual cards, and moves to Oracle Always Free if that sign-up succeeds (ADR-0009). NFR-7 allows at most about EUR 10 a month until then; A-4, OQ-5 and the self-hosting risk in §9 follow. OQ-1 is answered by the mapping spike. Approved by the project owner.
- **v1.1 (2026-12-02):** FR-9 now includes a network-wide list of running trains and a route progress panel for a selected train. Estimated train positions stay out of scope. The scope cut order in §9 names both as the second cut. Approved by the project owner.

---
Next document: System Design.
