# ERD: TripSight

**Version:** 1.1 · **Date:** 2026-12-02 · **Status:** Approved (v1.1, 2026-12-02) · **Implements:** [PRD v1.0](prd.md), [System Design v1.0](system-design.md)

## 1. Scope

**Covers:** the PostgreSQL + PostGIS schema for these parts of the system:
- reference data: stations, operators, the GTFS mapping
- the rail archive: services, stops, disruptions
- live Observations
- data-quality rules
- ingestion bookkeeping
- reconciliation results
- the rollup tables the dashboard reads

**Excluded:**
- BullMQ state, which lives in Redis and is not modelled here
- users and accounts, which do not exist (PRD §4)
- estimated train positions, which are deferred

**Conventions:**
- **Naming:**
  - Table and column names are `snake_case`, and table names are singular.
  - Enumerations are PostgreSQL `enum` types.
  - Configured thresholds are stated where they are used.
- **Keys and time:**
  - Natural keys are used where the source provides a stable one, such as `station_code` or the archive's own IDs. Otherwise the key is `bigint generated always as identity`.
  - Every timestamp is `timestamptz`. `operating_day` is a `date` in Europe/Amsterdam with GTFS semantics: a service belongs to the operating day of its first scheduled departure, even after midnight.
- **Delays:** stored as integers, in the unit the source gives. The archive gives minutes and the live feed gives seconds. Conversion happens in rollups and reconciliation, never at load time.
- **Partitioning:** **[P]** marks a table range-partitioned by month on `operating_day`. PostgreSQL requires the partition key in every primary key and unique constraint of such a table, which is why `operating_day` appears in those keys.
- **Foreign keys** are declared between tables that TripSight owns. A code that comes from an external source is a **logical reference** with no FK. A row with an unknown code must still be stored and flagged (FR-4), and an FK would reject it.

## 2. Entities

### Reference data

#### station
| Field | Type | Constraints | Notes |
|---|---|---|---|
| station_code | text | PK | Rijden de Treinen code, e.g. `UT`. The same code as GTFS `zone_id` `IFF:<code>` |
| uic_code | text | UNIQUE, NULL | |
| name_short | text | NOT NULL | |
| name_medium | text | NOT NULL | |
| name_long | text | NOT NULL | Display name |
| country | char(2) | NOT NULL | KPIs use `country = 'NL'` only (PRD FR-6) |
| station_type | text | NOT NULL | E.g. `knooppuntIntercitystation`, as published |
| location | geometry(Point, 4326) | NOT NULL | From `geo_lat` and `geo_lng` |

#### operator
| Field | Type | Constraints | Notes |
|---|---|---|---|
| operator_code | text | PK | The value of the archive's `Service:Company`, e.g. `NS`, `Arriva`, `DB` |
| name | text | NOT NULL | |
| gtfs_agency_id | text | UNIQUE, NULL | The matching GTFS `agency_id`, e.g. `NS` or `IFF:DB`, so that live data can be attributed (OQ-2) |

#### gtfs_trip
Replaced as a whole by each daily static GTFS load (System Design §5.3). Rail operators only.

| Field | Type | Constraints | Notes |
|---|---|---|---|
| gtfs_trip_id | text | PK | GTFS `trip_id` |
| train_number | integer | NULL | From `trip_short_name`. NULL when it is not a number, and then counted as unmapped |
| gtfs_agency_id | text | NOT NULL | Through `routes.txt` |
| feed_date | date | NOT NULL | Date of the static feed it came from |

#### gtfs_stop
| Field | Type | Constraints | Notes |
|---|---|---|---|
| gtfs_stop_id | text | PK | GTFS `stop_id` |
| station_code | text | NULL | From `zone_id` `IFF:<code>`, uppercased. NULL when there is no `IFF:` zone. Logical reference to `station` |
| feed_date | date | NOT NULL | |

### Rail archive

#### archive_service [P]
One row per archive `Service`.

| Field | Type | Constraints | Notes |
|---|---|---|---|
| operating_day | date | PK (part) | `Service:Date` |
| rdt_service_id | bigint | PK (part) | `Service:RDT-ID` |
| train_number | integer | NOT NULL | `Service:Train number` |
| service_type | text | NOT NULL | E.g. `Intercity`, `Stoptrein` |
| operator_code | text | NOT NULL | Logical reference to `operator` |
| completely_cancelled | boolean | NOT NULL | |
| partly_cancelled | boolean | NOT NULL | |
| max_delay_min | integer | NULL | As published. Not used in statistics, because stops carry the measured delays |

#### archive_stop [P]
One row per archive `Stop` (an *Archive Record*, as defined in the glossary). About 2M rows a month.

| Field | Type | Constraints | Notes |
|---|---|---|---|
| operating_day | date | PK (part), FK (part) | Copied from the service, because the partition key must be on the row |
| rdt_stop_id | bigint | PK (part) | `Stop:RDT-ID` |
| rdt_service_id | bigint | NOT NULL, FK (part) | Together with `operating_day`, a reference to `archive_service` |
| station_code | text | NOT NULL | Logical reference to `station` (DQ-003 when unknown) |
| arrival_planned | timestamptz | NULL | NULL at the first stop |
| arrival_delay_min | integer | NULL | |
| arrival_cancelled | boolean | NULL | |
| departure_planned | timestamptz | NULL | NULL at the last stop |
| departure_delay_min | integer | NULL | |
| departure_cancelled | boolean | NULL | |
| platform_planned | text | NULL | |
| platform_actual | text | NULL | |
| platform_changed | boolean | NOT NULL | |
| quality_flags | text[] | NULL | IDs of the `data_quality_rule`s this row breaks. NULL means clean. Statistics read only rows where this is NULL |

#### disruption
Small: thousands of rows a year, not partitioned.

| Field | Type | Constraints | Notes |
|---|---|---|---|
| rdt_disruption_id | bigint | PK | `rdt_id` |
| ns_lines | text | NULL | |
| rdt_lines | text | NULL | |
| cause_en | text | NULL | |
| cause_nl | text | NULL | |
| statistical_cause_en | text | NULL | |
| cause_group | text | NULL | E.g. `accidents` |
| start_time | timestamptz | NOT NULL | |
| end_time | timestamptz | NULL | |
| duration_min | integer | NULL | |

#### disruption_station
The stations a disruption affected, taken from `rdt_station_codes`.

| Field | Type | Constraints | Notes |
|---|---|---|---|
| rdt_disruption_id | bigint | PK (part), FK → disruption ON DELETE CASCADE | |
| station_code | text | PK (part) | Logical reference to `station` |

### Live capture

#### observation [P]
The latest captured state of one stop (ADR-0003). About 65k rows a day.

| Field | Type | Constraints | Notes |
|---|---|---|---|
| operating_day | date | PK (part) | From the GTFS-RT `start_date` |
| train_number | integer | PK (part) | Through `gtfs_trip` |
| station_code | text | PK (part) | Through `gtfs_stop`. Logical reference to `station` |
| operator_code | text | NULL | Through `gtfs_trip.gtfs_agency_id` → `operator`. NULL when the agency is not mapped |
| gtfs_trip_id | text | NOT NULL | Kept to trace an observation back to the feed |
| arrival_planned | timestamptz | NULL | Event `time` minus `delay` |
| arrival_delay_s | integer | NULL | |
| departure_planned | timestamptz | NULL | |
| departure_delay_s | integer | NULL | |
| stop_cancelled | boolean | NOT NULL | GTFS-RT stop `SKIPPED` |
| trip_cancelled | boolean | NOT NULL | GTFS-RT trip `CANCELED` |
| feed_timestamp | timestamptz | NOT NULL | Header timestamp of the snapshot that last **changed** this row. An upsert applies only when the incoming value is newer |
| first_seen_at | timestamptz | NOT NULL | |
| last_seen_at | timestamptz | NOT NULL | Last snapshot that **contained** this stop, changed or not |
| quality_flags | text[] | NULL | Same meaning as on `archive_stop` |

#### live_unmapped
Live entries that could not be mapped (FR-3), counted per day.

| Field | Type | Constraints | Notes |
|---|---|---|---|
| operating_day | date | PK (part) | |
| kind | unmapped_kind (`trip`, `stop`) | PK (part) | |
| gtfs_id | text | PK (part) | The unmapped `trip_id` or `stop_id` |
| occurrences | integer | NOT NULL | How many snapshots contained it |
| first_seen_at | timestamptz | NOT NULL | |
| last_seen_at | timestamptz | NOT NULL | |

### Data quality

#### data_quality_rule
Seeded by migration. A new rule is a new migration. A rule's ID is never reused.

| Field | Type | Constraints | Notes |
|---|---|---|---|
| rule_id | text | PK | E.g. `DQ-001` |
| applies_to | dq_target (`archive_stop`, `observation`, `both`) | NOT NULL | |
| description | text | NOT NULL | Human-readable condition |

Initial rules. The thresholds are *(initial)* until PRD OQ-4 is answered:

| Rule | Applies to | Condition |
|---|---|---|
| DQ-001 | both | Arrival or departure delay ≥ 1440 minutes (the artefact of trains that cross midnight) |
| DQ-002 | both | Arrival or departure delay < −60 minutes |
| DQ-003 | both | `station_code` not present in `station` |
| DQ-004 | both | Planned time more than 30 hours after the start of the operating day, or before it |

### Ingestion bookkeeping

#### ingestion_run
One load of one source unit (an *Ingestion Run*).

| Field | Type | Constraints | Notes |
|---|---|---|---|
| run_id | bigint | PK, identity | |
| kind | run_kind (`archive_services`, `archive_disruptions`, `stations`, `gtfs_static`) | NOT NULL | |
| source_url | text | NOT NULL | |
| source_version | text | NOT NULL | The source's ETag, or else its Last-Modified value |
| period_start | date | NULL | First operating day the file covers |
| period_end | date | NULL | Last operating day the file covers |
| status | run_status (`queued`, `running`, `succeeded`, `failed`) | NOT NULL | |
| total_chunks | integer | NULL | Known once the file has been split |
| error | text | NULL | Last error message, when `failed` |
| created_at | timestamptz | NOT NULL, default `now()` | |
| started_at | timestamptz | NULL | |
| finished_at | timestamptz | NULL | |

#### ingestion_run_chunk
A chunk that has committed. It is written **in the same transaction** as the chunk's data (System Design §5.1).

| Field | Type | Constraints | Notes |
|---|---|---|---|
| run_id | bigint | PK (part), FK → ingestion_run ON DELETE CASCADE | |
| chunk_index | integer | PK (part) | 0-based and deterministic for a given file |
| row_count | integer | NOT NULL | Rows read from the file |
| inserted_count | integer | NOT NULL | Rows actually inserted. Lower than `row_count` when the rows already existed |
| committed_at | timestamptz | NOT NULL | |

### Reconciliation

#### reconciliation_month
| Field | Type | Constraints | Notes |
|---|---|---|---|
| month | date | PK, CHECK day = 1 | First day of the month |
| status | run_status | NOT NULL | Reuses the enum |
| matched | integer | NULL | Counts per category, filled on success |
| missing_in_live | integer | NULL | |
| missing_in_archive | integer | NULL | |
| delay_mismatch | integer | NULL | |
| finished_at | timestamptz | NULL | |

#### reconciliation_item
The **non-matched** keys only; matched keys are only counted. A re-run replaces the month's rows in one transaction.

| Field | Type | Constraints | Notes |
|---|---|---|---|
| month | date | FK → reconciliation_month ON DELETE CASCADE | |
| operating_day | date | PK (part) | |
| train_number | integer | PK (part) | |
| station_code | text | PK (part) | |
| category | recon_category (`missing_in_live`, `missing_in_archive`, `delay_mismatch`) | NOT NULL | |
| archive_delay_min | integer | NULL | Arrival delay, or the departure delay at a first stop |
| live_delay_min | integer | NULL | Live seconds ÷ 60, rounded to the nearest minute. Mismatch when the absolute difference from the archive value is > 1 |

### Rollups (read model for the dashboard)

The two tables below hold the same three counts and two delay totals:

- `stops_total`: stops that have a planned arrival or departure, excluding rows with `quality_flags`.
- `stops_on_time`: of those, stops not cancelled whose delay is < 5 min. The delay is the arrival delay, or the departure delay at a first stop.
- `stops_cancelled`: cancelled stops.
- `delay_sum_min` and `delay_count`: totals over stops that are not cancelled, so that the average delay is `delay_sum_min / delay_count`.

A rollup row is rebuilt for every day that a run touched (System Design §5.1–5.2).

#### stats_daily
Grain: (operating day, station, operator). Used by the overview and the operator pages, and by the station page over long periods.

| Field | Type | Constraints | Notes |
|---|---|---|---|
| operating_day | date | PK (part) | |
| station_code | text | PK (part) | Logical reference to `station` |
| operator_code | text | PK (part) | Logical reference. Live rows with no operator use `UNKNOWN` |
| source | stats_source (`archive`, `live`) | NOT NULL | `live` = provisional (FR-11) |
| stops_total | integer | NOT NULL | |
| stops_on_time | integer | NOT NULL | |
| stops_cancelled | integer | NOT NULL | |
| delay_sum_min | bigint | NOT NULL | |
| delay_count | integer | NOT NULL | |

#### stats_station_heatmap
Grain: (month, station, ISO day of week, local hour of the planned time). Used by the station heatmap (FR-7).

| Field | Type | Constraints | Notes |
|---|---|---|---|
| month | date | PK (part) | First day of the month |
| station_code | text | PK (part) | |
| iso_dow | smallint | PK (part), CHECK 1–7 | |
| local_hour | smallint | PK (part), CHECK 0–23 | Europe/Amsterdam |
| source | stats_source | NOT NULL | |
| stops_total | integer | NOT NULL | |
| stops_on_time | integer | NOT NULL | |
| stops_cancelled | integer | NOT NULL | |
| delay_sum_min | bigint | NOT NULL | |
| delay_count | integer | NOT NULL | |

## 3. Relationships

**Declared with an FK:**
- An `archive_service` has one or more `archive_stop`s; each `archive_stop` belongs to exactly one `archive_service` (1:N, FK on `operating_day` + `rdt_service_id`).
- A `disruption` affects one or more stations, listed in `disruption_station` (1:N).
- An `ingestion_run` has zero or more committed `ingestion_run_chunk`s (1:N).
- A `reconciliation_month` has zero or more `reconciliation_item`s (1:N).

**Logical, with no FK because the code comes from an external source** (see Conventions):
- A `station` is referenced by many `archive_stop`s, `observation`s, `gtfs_stop`s, `disruption_station`s, `stats_daily` rows and `stats_station_heatmap` rows (1:N each).
- An `operator` is referenced by many `archive_service`s, `observation`s, `gtfs_trip`s (through `gtfs_agency_id`) and `stats_daily` rows (1:N each).
- A `data_quality_rule` is referenced by many `archive_stop`s and `observation`s through their `quality_flags` arrays (1:N).

**Matched by key, not referenced:** an `observation` and an `archive_stop` describe the same real stop when their (operating day, train number, station code) agree. The train number comes from the stop's `archive_service`. This is the join that reconciliation runs. It is deliberately not an FK, because either side may exist without the other.

## 4. Diagram

Solid lines are declared FKs; dotted lines are logical references.

```mermaid
erDiagram
    ARCHIVE_SERVICE ||--|{ ARCHIVE_STOP : has
    DISRUPTION ||--|{ DISRUPTION_STATION : affects
    INGESTION_RUN ||--o{ INGESTION_RUN_CHUNK : commits
    RECONCILIATION_MONTH ||--o{ RECONCILIATION_ITEM : lists

    STATION ||..o{ ARCHIVE_STOP : "called at"
    STATION ||..o{ OBSERVATION : "observed at"
    STATION ||..o{ GTFS_STOP : "maps to"
    STATION ||..o{ DISRUPTION_STATION : "affected"
    STATION ||..o{ STATS_DAILY : "aggregated for"
    STATION ||..o{ STATS_STATION_HEATMAP : "aggregated for"

    OPERATOR ||..o{ ARCHIVE_SERVICE : runs
    OPERATOR ||..o{ OBSERVATION : runs
    OPERATOR ||..o{ GTFS_TRIP : "agency of"
    OPERATOR ||..o{ STATS_DAILY : "aggregated for"

    DATA_QUALITY_RULE ||..o{ ARCHIVE_STOP : flags
    DATA_QUALITY_RULE ||..o{ OBSERVATION : flags

    STATION {
        text station_code PK
        text name_long
        char country
        geometry location
    }
    OPERATOR {
        text operator_code PK
        text gtfs_agency_id
    }
    GTFS_TRIP {
        text gtfs_trip_id PK
        int train_number
        text gtfs_agency_id
    }
    GTFS_STOP {
        text gtfs_stop_id PK
        text station_code
    }
    ARCHIVE_SERVICE {
        date operating_day PK
        bigint rdt_service_id PK
        int train_number
        text operator_code
    }
    ARCHIVE_STOP {
        date operating_day PK
        bigint rdt_stop_id PK
        bigint rdt_service_id FK
        text station_code
        int arrival_delay_min
        text_array quality_flags
    }
    OBSERVATION {
        date operating_day PK
        int train_number PK
        text station_code PK
        int arrival_delay_s
        timestamptz feed_timestamp
        text_array quality_flags
    }
    LIVE_UNMAPPED {
        date operating_day PK
        text kind PK
        text gtfs_id PK
        int occurrences
    }
    DISRUPTION {
        bigint rdt_disruption_id PK
        text cause_group
        timestamptz start_time
    }
    DISRUPTION_STATION {
        bigint rdt_disruption_id PK
        text station_code PK
    }
    DATA_QUALITY_RULE {
        text rule_id PK
        text applies_to
    }
    INGESTION_RUN {
        bigint run_id PK
        text kind
        text source_url
        text source_version
        text status
    }
    INGESTION_RUN_CHUNK {
        bigint run_id PK
        int chunk_index PK
        int inserted_count
    }
    RECONCILIATION_MONTH {
        date month PK
        text status
    }
    RECONCILIATION_ITEM {
        date operating_day PK
        int train_number PK
        text station_code PK
        text category
    }
    STATS_DAILY {
        date operating_day PK
        text station_code PK
        text operator_code PK
        text source
    }
    STATS_STATION_HEATMAP {
        date month PK
        text station_code PK
        smallint iso_dow PK
        smallint local_hour PK
    }
```

`LIVE_UNMAPPED` has no relationships on purpose: it records exactly the entries that could not be linked to anything.

## 5. Indexes & Constraints

**Correctness guarantees:**
- **Idempotent archive load:** the primary keys `(operating_day, rdt_service_id)` and `(operating_day, rdt_stop_id)` combined with `INSERT … ON CONFLICT DO NOTHING`. Loading a file twice changes nothing.
- **One active run per source version:** a partial unique index on `ingestion_run (kind, source_url, source_version) WHERE status IN ('queued', 'running', 'succeeded')`. Starting a run that is already active or done returns the existing run (System Design §5.1). A `failed` run can be retried, and the retry resumes its chunks.
- **Resumable chunks:** the primary key `(run_id, chunk_index)` on `ingestion_run_chunk`. The row is inserted in the chunk's own data transaction, so "chunk recorded" and "chunk loaded" cannot disagree.
- **Monotonic live upsert:** the primary key on `observation` combined with `ON CONFLICT … DO UPDATE … WHERE excluded.feed_timestamp > observation.feed_timestamp`.
- **Foreign keys:**
  - `archive_stop → archive_service`: `ON DELETE CASCADE`, so that dropping a month removes both. Within a chunk, services are inserted before stops. The cost of this FK during bulk load is measured in the backfill (§6, OQ-4).
  - `ingestion_run_chunk`, `disruption_station`, `reconciliation_item`: `ON DELETE CASCADE` to their parent. A parent is only deleted when its whole record is rebuilt.
- **`CHECK` constraints:**
  - `reconciliation_month.month` is the first day of a month.
  - `iso_dow` is between 1 and 7.
  - `local_hour` is between 0 and 23.

**Indexes for read paths.** The initial set is below. Further indexes are added only with before/after measurements (System Design §7).
- `station`: GiST index on `location`, for the bounding-box query of the live map.
- `observation`: `(operating_day, station_code)`, for the live map's current-day lookup per station.
- `archive_stop`: `(station_code, operating_day)` inside each partition, for station drill-downs and the reconciliation join.
- `archive_service`: `(operating_day, train_number)`, for the reconciliation join.
- `stats_daily`: the primary key covers lookups by day. A second index on `(station_code, operating_day)` serves the station page, and one on `(operator_code, operating_day)` serves the operator comparison.
- `disruption`: `(start_time)`, for the timeline.
- `reconciliation_item`: `(month, category)`.

**Partitions:**
- **Partitioned tables:** `archive_service`, `archive_stop` and `observation` are partitioned by month on `operating_day`.
- **Creation:** partitions are created before data arrives, by the archive run for its period and by a monthly maintenance job for observations.
- **No default partition:** a row outside every partition fails loudly instead of landing in a catch-all.

## 6. Open Questions

- **OQ-1: duplicate train numbers.** Can two archive services share a train number on the same operating day, for example when a train splits or when two operators reuse a number? If they can, the reconciliation key is ambiguous. Measure it in the first archive load. If duplicates exist, add a data-quality rule that flags both, and exclude those keys from reconciliation.
- **OQ-2: operator mapping.** Archive operator names (`NS`, `Arriva`, `DB`, ...) and GTFS `agency_id`s (`NS`, `ARR`, `IFF:DB`, ...) are not identical. The `operator.gtfs_agency_id` mapping is seeded by hand. Agencies left unmapped show as `UNKNOWN` in provisional operator statistics.
- **OQ-3: re-published archive files.** If Rijden de Treinen re-publishes a month with corrections (a new ETag), `ON CONFLICT DO NOTHING` keeps the old rows. Reloading a month would mean dropping and rebuilding its partition, which is a destructive operation that needs approval. This ERD does not model reloads; decide if it ever happens.
- **OQ-4: cost of the archive FK.** If the `archive_stop → archive_service` FK makes the backfill miss NFR-3, the fallback is to validate the relationship once per chunk with a query instead of a declared FK. That is a documented revision, not a silent drop.
- **OQ-5: station list version.** Rijden de Treinen publishes dated station lists, the latest from 2023-09. Stations opened since then trigger DQ-003 until the list is updated. Check during the first load how many rows that affects.

## Change notes

- **v1.1 (2026-12-02):** the `dq_target` enum gains the value `both`. The four initial rules apply to both tables, and a rule has one row (`rule_id` is the primary key), so the two-value enum could not hold them. Approved by the project owner.

---
Next: ADR-0001 to ADR-0008.
