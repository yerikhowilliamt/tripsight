# System Design: TripSight

**Version:** 1.2 · **Date:** 2026-12-02 · **Status:** Approved (v1.2, 2026-12-02) · **Implements:** [PRD v1.1](prd.md)

## 1. Overview

TripSight loads the Dutch rail archive, captures the live GTFS-Realtime feed, reconciles the two every month, and serves a public read-only dashboard over the result. This document covers how those parts are built and deployed.

**In scope:**
- archive, reference and live ingestion (FR-1 to FR-4)
- reconciliation (FR-5)
- the dashboard API and web app (FR-6 to FR-13)
- admin operations (FR-14)
- observability, CI/CD and hosting

**Out of scope:** everything in PRD §4 (Non-Goals). Nothing here should be read as preparing for those features.

## 2. Goals & Constraints

| Driver | Value | Source |
|---|---|---|
| Data volume | About 180M archive stops (2019 → now), about 2M new stops a month; about 2M observations a month | PRD G1, G2 |
| Live feed | A snapshot of about 1.8 MB, with about 3.3k trips and about 50k stop updates, refreshed about every 30 s; no SLA | Measured 2026-12-02 |
| Query latency | p95 < 500 ms per dashboard endpoint *(initial)* | NFR-1 |
| Live freshness | Observation stored < 2 min after the snapshot *(initial)* | NFR-2 |
| Cost | EUR 0 per month; at most about EUR 5 on the fallback host | NFR-7 |
| Timeline | Live by 2027-02-28, one developer, about 3–4 h per weekday | PRD G6 |
| Team skills | TypeScript, NestJS, PostgreSQL | Author's background |

Priorities follow maintainability → simplicity → testability → performance. The exception is the query paths in NFR-1, where performance *is* the deliverable. Every optimisation there is measured before and after it is made.

## 3. High-Level Architecture

The backend is a **modular monolith**: one TypeScript codebase that runs as **two processes**, `api` and `worker`, sharing one PostgreSQL database and one Redis instance ([ADR-0004](adrs/0004-modular-monolith-api-and-worker.md)). The web app is deployed separately on Vercel.

```mermaid
flowchart LR
  subgraph Sources
    RDT[Rijden de Treinen<br/>archive CSV]
    GS[OVapi static GTFS<br/>daily zip]
    RT[OVapi GTFS-RT<br/>trainUpdates.pb]
  end

  subgraph VM["Oracle VM — Docker Compose"]
    CADDY[Caddy<br/>TLS, reverse proxy]
    API[api<br/>NestJS HTTP]
    WORKER[worker<br/>NestJS + BullMQ]
    REDIS[(Redis<br/>BullMQ queues)]
    PG[(PostgreSQL + PostGIS)]
    CACHE[/file cache<br/>on disk/]
    ALLOY[Grafana Alloy]
  end

  WEB[web<br/>Next.js on Vercel]
  BROWSER((Visitor))
  GRAFANA[Grafana Cloud]

  RDT --> WORKER
  GS --> WORKER
  RT --> WORKER
  WORKER <--> REDIS
  WORKER --> CACHE
  WORKER --> PG
  API --> PG
  API --> REDIS
  BROWSER --> WEB
  WEB --> CADDY --> API
  BROWSER -- live map polling --> CADDY
  ALLOY -. logs + metrics .-> GRAFANA
```

Only Caddy is reachable from the internet, on ports 80 and 443. PostgreSQL, Redis and the metrics endpoints stay on the Compose network.

## 4. Component Breakdown

### Repository layout

```
apps/api        NestJS HTTP app: public read endpoints + admin endpoints
apps/worker     NestJS standalone app: BullMQ processors and the live-poll scheduler
apps/web        Next.js dashboard
packages/contracts   zod schemas for API requests/responses, shared by api and web
packages/db     Kysely database types, migrations, shared SQL (used by api and worker)
```

npm workspaces, the same layout as the author's earlier projects. `packages/db` exists because both processes read and write the same tables. Keeping the schema and the migrations in one place stops the two processes from drifting apart.

### Modules inside api and worker

| Module | Process | Responsibility |
|---|---|---|
| `archive` | worker | Downloads archive files to the file cache, then splits a file into deterministic chunks and loads each chunk (FR-1) |
| `reference` | worker | Loads the daily static GTFS (rail operators only) into the trip and stop mapping tables, and loads the station list (FR-3) |
| `live` | worker | Polls the GTFS-RT feed, decodes it, maps GTFS IDs to train numbers and station codes, and upserts Observations (FR-2) |
| `quality` | worker | Applies the data-quality rules during loading and writes Data Quality Flags (FR-4) |
| `reconciliation` | worker | Compares one month of Observations with Archive Records and stores the result (FR-5) |
| `rollups` | worker | Rebuilds the pre-aggregated statistics for the days a run touched (FR-6 to FR-8, FR-11) |
| `stats` | api | Read endpoints for the overview, stations, operators, disruptions and reconciliation (FR-6 to FR-12) |
| `live-map` | api | Read endpoints for current station delays, the running-train list and one train's route progress (FR-9). All three read today's `observation` rows |
| `admin` | api | Endpoints, protected by a token, that start, list and retry ingestion runs (FR-14). This module only enqueues jobs; it never loads data itself |
| `health` / `metrics` | both | Liveness probe and the Prometheus `/metrics` endpoint |

**Why api and worker are separate processes.** The work is lopsided. A backfill chunk keeps a CPU core busy for seconds and holds a database transaction open. In a separate process it cannot slow down an HTTP request. The worker can also be restarted (after a deploy or a crash) without dropping API traffic, and the other way round.

## 5. Data Flow

### 5.1 Archive ingestion (FR-1, FR-4, FR-5)

1. The admin endpoint, or the monthly check, enqueues an `archive-file` job for one file URL.
2. Starting a run for a file that already has a run in `running` or `succeeded` status returns that run instead of creating a second one.
3. The worker downloads the file once to the file cache. The URL plus its ETag or Last-Modified header identifies the cached copy.
4. The worker splits the file into **chunks of 50,000 data rows** (configurable). A chunk's boundaries depend only on the file's content, so the same file always produces the same chunks.
5. Each chunk runs in **one database transaction**:
   1. `COPY` the rows into a temporary staging table;
   2. apply the data-quality rules (a flag on each failing row);
   3. `INSERT … ON CONFLICT DO NOTHING` into the target table, keyed by the archive's own stop ID;
   4. record the chunk as done in `ingestion_run_chunk`.

   Because the data and the progress record commit together, a crash loses at most the chunk in progress. On resume, the worker skips the chunks already recorded as done.
6. When the last chunk commits, the run becomes `succeeded`. The worker then enqueues `rollups` for the affected days and, for a monthly archive file, `reconciliation` for that month.

### 5.2 Live capture (FR-2, FR-3, FR-11)

```mermaid
sequenceDiagram
  participant S as BullMQ job scheduler (every 30 s)
  participant W as worker / live
  participant F as OVapi trainUpdates.pb
  participant DB as PostgreSQL

  S->>W: live-poll job (concurrency 1)
  W->>F: GET (If-None-Match: last ETag, gzip, User-Agent)
  alt 304 Not Modified
    F-->>W: 304
    W->>W: metric feed_not_modified++
  else 200
    F-->>W: snapshot (protobuf)
    W->>W: decode, map trip_id → train number, stop_id → station code
    W->>DB: one statement: upsert all observations of the snapshot<br/>ON CONFLICT (operating_day, train_number, station_code)<br/>DO UPDATE … WHERE excluded.feed_timestamp > observation.feed_timestamp
    W->>W: metrics: snapshot age, rows upserted, unmapped entries
  end
```

- **One poll at a time.** The poll runs as a BullMQ job scheduler with concurrency 1 on its queue, so polls never overlap, even with more than one worker.
- **Old snapshots never win.** The `WHERE excluded.feed_timestamp > …` guard means a late or repeated snapshot can never overwrite newer data.
- **Unmapped entries are kept and counted.** A trip without a train number, or a stop without an `IFF:` station code, is counted and logged with its ID, never dropped silently (FR-3).
- **Rollups are refreshed every 15 minutes, provisional days only.** The worker rebuilds the rollups only for days not yet covered by the archive. Those rows carry `source = 'live'`, and the API exposes that field so the web app can show the *provisional* label.

### 5.3 Reference data

A daily `gtfs-static` job downloads `gtfs-nl.zip` (about 280 MB), unless its ETag is unchanged. The job reads only:

- `agency.txt`, `routes.txt` (rail route types),
- `trips.txt` (`trip_id` → `trip_short_name`, plus `realtime_trip_id`),
- `stops.txt` (`stop_id` → `zone_id` `IFF:<code>`).

The mapping tables are replaced in one transaction. The 1.3 GB `stop_times.txt` is not needed, because GTFS-RT gives both the absolute time and the delay, and the planned time is their difference.

### 5.4 Dashboard read path

1. The browser loads a page from Vercel.
2. Next.js server components fetch from the API with time-based revalidation: 1 hour for archive-backed pages, 60 s for provisional ones.
3. The live map polls `/live/stations` and `/live/trains` from the browser every 30 s, and `/live/trains/{operatingDay}/{trainNumber}` every 30 s while a train is selected. One open tab makes about 6 requests a minute, well under the rate limit.
4. Every statistics endpoint reads **rollup tables**, not the raw stop tables. Only the reconciliation drill-down reads raw rows, and only for one month at a time.

## 6. Technology Choices & Trade-offs

| Area | Choice | Why | Trade-off | Alternative and why not |
|---|---|---|---|---|
| Data source | Rijden de Treinen archive + OVapi GTFS-RT | Large history **and** a live feed from the same domain, with open licences ([ADR-0001](adrs/0001-dutch-rail-data-instead-of-nyc-taxi.md)) | A smaller role for PostGIS than the roadmap planned | NYC taxi: no live feed. UK rail: access capped and the feeds were mid-migration |
| Live source | GTFS-RT polling every 30 s ([ADR-0002](adrs/0002-gtfs-realtime-polling-for-live-data.md)) | Stateless, an international standard, and the same skills would carry over to UK feeds | 30 s granularity; arrivals between polls are recorded only at their latest state | ZeroMQ InfoPlus: richer, but needs a long-lived connection, has no replay after a disconnect, and the format exists only in the Netherlands |
| Live storage | Latest state per stop ([ADR-0003](adrs/0003-observations-store-latest-state.md)) | About 65k rows a day instead of about 144M | No history of how a delay developed during the day | Raw snapshots: too big for the gain |
| Language / framework | TypeScript, NestJS | The author's strongest stack, so the time goes into the hard problems | Shows no second language | Go: common in UK fintech, but learning it would cost weeks of a 12-week timebox |
| Architecture | Modular monolith, api + worker ([ADR-0004](adrs/0004-modular-monolith-api-and-worker.md)) | One codebase, one schema, one deploy; the processes are split only where the work differs | Both processes go down with the VM | Microservices: no team or load that justifies them |
| Database | PostgreSQL 17 + PostGIS | Range partitioning, BRIN, `COPY`, window functions, geometry | One engine does everything, so one bad query can hurt every page | A separate analytics engine (ClickHouse, DuckDB): faster scans, but a second datastore to operate, and it would hide the PostgreSQL tuning this project exists to show |
| Data access | Kysely + SQL migrations, no ORM ([ADR-0005](adrs/0005-kysely-and-sql-migrations-instead-of-prisma.md)) | Partitioned tables, `COPY`, PostGIS types and rollup SQL are first-class | More SQL to write and review by hand | Prisma: weak or no support for every item in the "Why" column |
| Queue | BullMQ + Redis ([ADR-0006](adrs/0006-bullmq-for-job-queues.md)) | Job schedulers, retries with backoff, per-queue concurrency, a progress API | A second datastore to run; Redis must persist (AOF, `noeviction`) | pg-boss: one store fewer and enqueueing in the same transaction, but less common in job postings and no Redis experience to show |
| Hosting | Oracle Always Free VM + Docker Compose; Hetzner as the fallback ([ADR-0007](adrs/0007-self-hosted-vm-with-docker-compose.md)) | EUR 0, 200 GB disk (the full dataset fits), 12 GB RAM | Self-managed backups, patches and TLS; a single point of failure; Oracle may reclaim an idle VM | Free PaaS: none runs an always-on worker; free databases are 0.5–1 GB, or expire |
| Truth model | Archive authoritative, live provisional ([ADR-0008](adrs/0008-archive-is-authoritative-live-is-provisional.md)) | Recent days have figures while the archive month is pending, and the switch to the archive is explicit | Recent figures can change when the archive arrives | Live only: incomplete. Archive only: a month blind |
| Web | Next.js, MapLibre GL, ECharts, shadcn/ui + Tailwind, on Vercel Hobby | Known stack; MapLibre needs no token; ECharts handles heatmaps and long series | A second host to configure | Serving the web app from the VM: one less host, but more load and more operations on the VM |
| Tests | Jest + Testcontainers (`imresamu/postgis` image, PostgreSQL 17, pinned by digest) | Database guarantees are proven on the real engine (NFR-4) | Slower tests; Docker needed in CI | Mocks or SQLite: they cannot prove `ON CONFLICT`, partition routing or PostGIS behaviour |
| Observability | pino → stdout; prom-client `/metrics`; Grafana Alloy → Grafana Cloud Free | Managed dashboards at no cost, with 10k series and 14 days of retention | Data leaves the VM; only 14 days of history | Self-hosted Prometheus and Grafana: more memory and more operations on the same VM |
| CI/CD | GitHub Actions; images on GHCR; deploy started by hand over SSH | Simple, visible, free for public repositories | Deploys are not continuous | Push-to-deploy: unnecessary for one developer |

## 7. Scaling & Cost Considerations

**Storage.**
- About 180M stops at roughly 150–200 bytes per row, plus indexes, is an estimated **40–60 GB**. This is an estimate and is measured during the first backfill.
- Observations and rollups add a few GB a year.
- That fits the 200 GB disk with room to spare.
- Retention: no data is deleted. A retention policy is written when the disk passes 50% (bootstrap decision).

**Partitioning.**
- The archive stop table and the observation table are range-partitioned **by month on `operating_day`**. Each partition holds about 2M rows.
- Reconciliation and rollup rebuilds touch a single partition.
- Re-loading a month can detach and attach its partition instead of deleting rows.
- Index choices (B-tree on lookup keys, BRIN on time columns inside large partitions) are made by measurement in the performance milestone. Nothing is added in advance.

**The performance story depends on build order.** The first statistics endpoints are built against the raw stop tables and measured. Rollups and indexes come next, each with before/after numbers recorded (PRD G4). Building rollups first would leave no "before" to compare against.

**Compute.**
- The backfill is the heaviest workload: about 180M rows, measured against NFR-3.
- It runs once, chunk by chunk, with worker concurrency 2. That leaves the second core for the API and PostgreSQL.
- Live polling and the daily jobs are light.

**When this design stops fitting:**
1. **Many concurrent visitors.** Add a CDN cache in front of the API; responses can already be cached by HTTP headers.
2. **Data growing faster than about 2M rows a month** (for example, adding buses). Revisit partition size and the rollup grain.
3. **The VM reclaimed or too small.** Move the same Compose stack to Hetzner.

None of these is expected before launch.

**Cost.**
- EUR 0 on Oracle Always Free, Vercel Hobby and Grafana Cloud Free.
- The fallback is a small Hetzner VPS, about EUR 4–5 a month. The price is not verified (PRD OQ-5).

## 8. Security Considerations

- **No personal data.** TripSight has no users, so there are no accounts and no visitor data beyond standard access logs.
- **Public surface.**
  - Read-only `GET` endpoints, with input validated by the zod schemas in `packages/contracts`.
  - All SQL goes through Kysely or the `sql` template with bound parameters.
  - Rate limit: 60 requests per minute per IP on public endpoints, through `@nestjs/throttler`. This is a configured value; change it here first.
  - CORS allows only the web app's production origin and `http://localhost:3000`.
- **Admin surface.**
  - `/admin/*` requires `Authorization: Bearer <ADMIN_TOKEN>`, compared in constant time.
  - Admin endpoints only enqueue jobs or read run status.
  - The token lives in the VM's `.env` file and in GitHub Actions secrets, and never in the repository or in logs. pino redacts the `authorization` header.
- **Network.**
  - Only Caddy listens on public ports.
  - PostgreSQL, Redis and `/metrics` stay on the internal Compose network.
  - SSH accepts keys only.
  - The OCI security list and the host firewall allow only ports 22, 80 and 443.
- **Backups.**
  - Archive data can be rebuilt from the cached source files.
  - **Observations, ingestion runs and reconciliation results cannot be rebuilt.** A nightly `pg_dump` of only those tables goes to storage outside the VM.
  - The planned target is Oracle Object Storage on the Always Free tier. Its free quota is not verified (§9).
- **Third-party terms.**
  - Requests to OVapi send a `User-Agent` that names TripSight and a contact URL, and never a personal email address.
  - TripSight presents itself as an independent project, never as a transit agency.
  - Every page carries the CC BY 4.0 attribution (FR-13).

## 9. Open Questions / Risks

- **Live-to-archive mapping coverage** (PRD OQ-1). If many live trips do not map, reconciliation loses meaning. The first spike measures coverage before FR-2 is built.
- **Oracle idle reclaim and A1 capacity** (PRD OQ-5). Mitigation: the Compose stack must also run on the fallback host from day one, with no Oracle-specific services.
- **Backup target.** The Oracle Object Storage free quota is not verified. If it is not free, use a backup bucket on another free tier, or a local copy of the dump (lower guarantee). Decide before production data exists.
- **Backfill duration.** Not measured yet. If it is far over NFR-3, consider loading through `COPY` directly into partitions with indexes built after the load (a measured change).
- **Rollup grain.** The proposal is (operating day, station, operator) for the overview and operator pages, and (month, station, day of week, hour) for heatmaps. The ERD fixes it; the performance milestone validates it.
- **Redis durability.** BullMQ state (including run progress mirrored from PostgreSQL) needs AOF persistence and `maxmemory-policy noeviction`. PostgreSQL stays the source of truth for run progress, so losing Redis loses only queued jobs, which are re-enqueued from runs not yet finished.
- **Time zones.**
  - Timestamps are stored as `timestamptz`.
  - The operating day is a `date` in Europe/Amsterdam, following GTFS semantics: a service belongs to the operating day of its first scheduled departure, even after midnight.
  - Heatmap hours are local Europe/Amsterdam time.
  - A mistake here is exactly what produces the 1440-minute artefact, so tests cover the switches to and from daylight saving time, as well as services that cross midnight.

## Change notes

- **v1.2 (2026-12-02):** the PostGIS container image is `imresamu/postgis` instead of `postgis/postgis` (§6, Tests). `postgis/postgis` is published for amd64 only (checked 2026-12-02 on the `17-3.5`, `17-3.6` and `18-3.6` tags), while the development machine and the production VM are arm64. The same image is used for local runs, tests and production. Approved by the project owner.
- **v1.1 (2026-12-02):** follows PRD v1.1. The `live-map` module gains the running-train list and the route progress of one train (FR-9), and the live map's polling (§5) covers both. No schema change: both read the existing `observation` rows. Approved by the project owner.

---
Next: ERD (the data model has real complexity), then ADR-0001 to ADR-0008, which record the decisions referenced above.
