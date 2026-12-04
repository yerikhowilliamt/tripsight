# OQ-1: live-to-archive mapping coverage

**Status:** measured, 2026-12-03 to 2026-12-04. The result is input to a decision by the project owner; this document does not make it.
**Question:** PRD OQ-1, "What share of live trips and stops map to a train number and station code?" The System Design lists the same risk under its open risks: if many live trips do not map, reconciliation loses meaning.
**Code:** `spikes/oq1-mapping/` (throwaway scripts, outside the npm workspaces and outside `lint`, `typecheck`, `test` and `build`).

## Result

The owner's starting point is **95% of stop updates mapped**. Measured against the full key (operating day, train number and station code), **at most 98.70%** of stop updates map. The share that only needs a station code is **at most 99.14%**.

The shares of stop updates are upper bounds. The feed sends stop updates with no `stop_id` and no `stop_sequence`, which cannot be told apart, so they are counted by position and only a lower bound of them (1,086) can be given. The total of stop updates is therefore at least 155,305, and each share is at most the figure shown (see [Method](#method) and finding 6).

| Measure | Mapped | Total (at least) | Share (at most) |
|---|---:|---:|---:|
| Stop updates with the full key (operating day + train number + station code) | 153,286 | 155,305 | 98.70% |
| Stop updates with a station code (stop-only share) | 153,975 | 155,305 | 99.14% |
| Stop updates whose trip has a train number | 154,616 | 155,305 | 99.56% |
| Stop updates with the full key and a station code found in the archive's station list (letter case ignored) | 153,063 | 155,305 | 98.56% |

The shares of trips do not depend on this count:

| Measure | Mapped | Total | Share |
|---|---:|---:|---:|
| Trips with a train number | 10,997 | 11,094 | 99.13% |

- 169 of the 11,094 trips are marked `CANCELED`. They are counted like any other trip.
- Four joins were measured (see [Method](#method)). The feed's `trip_id` joins the `trip_id` column of `trips.txt` for 10,997 of 11,094 trips. The feed's own realtime trip ID joins the `realtime_trip_id` column for the same 10,997 trips. The feed's `trip_id` compared with the `realtime_trip_id` column matches **0** trips. The union of the joins maps the same 10,997 trips, so every share above is the same for each join that maps anything.
- The share is not the same for every day: see [By operating day](#by-operating-day).

## Sample

- **Window:** planned 24 h, 2026-12-03 00:43:42 UTC to 2026-12-04 00:43:42 UTC. One snapshot at least every 600 s (feed courtesy limit is 30 s).
- **Snapshots:** 103 feed responses saved (first 2026-12-03 00:43:43 UTC, last 2026-12-04 00:08:05 UTC). A full window at 600 s would hold about 144.
- **Answers:** 103 answers with status 200 and **0 answers with status 304**: the feed changed between every two polls. One request failed (`UND_ERR_CONNECT_TIMEOUT`, 2026-12-03 12:38 UTC).
- **Gaps** (times in Europe/Amsterdam, UTC+1):

  | From | To | Length | Cause |
  |---|---|---:|---|
  | 07:33 | 11:28 | 235 min | the capture was not running; the laptop was asleep or the host stopped the process, the log does not say which |
  | 13:28 | 13:48 | 20 min | one failed request (connect timeout) |
  | 14:18 | 16:58 | 159 min | the host stopped the capture process for low memory; it was started again |
  | 01:08 (04 Dec) | 01:43 (04 Dec) | 35 min | no poll after 01:08: the laptop went to sleep before the window ended; the process was stopped by hand afterwards |

  The first gap covers the Dutch morning peak and the third covers part of the afternoon of 2026-12-03. The result is therefore not a full-day sample, and this study does not show whether coverage differs by hour.
- **Trips and stop updates:** counted once over the whole window (see Method): 11,094 trips and at least 155,305 stop updates.

## Method

- **Operating day** is the feed's `start_date`. It is never derived from a timestamp.
- **Unit:** unique over the window. A trip is `(start_date, trip_id)`. A stop update is `(start_date, trip_id, stop_id)`. A trip that appears in 100 snapshots counts once. A stop update with neither a `stop_id` nor a `stop_sequence` has no identity, so it is counted by position: the most such entries one snapshot holds for the trip. That is a lower bound of the distinct updates, which makes every share of stop updates an upper bound.
- **Static reference:** the GTFS file `gtfs-nl.zip` (Last-Modified 2026-12-02 17:20 GMT). It was downloaded **twice**: the first copy, built from resumed downloads over several hours, was corrupt because the server replaced the file during the download, so it was discarded and the file was downloaded again from the start. The analysis uses the second copy. The resumed requests asked for no content encoding (a byte range cannot be taken from a gzip body), unlike the other requests. The project owner accepted both as exceptions to the rules on downloading once and on sending gzip. `trips.txt` supplies `trip_short_name`, and `stops.txt` supplies `zone_id` of the form `IFF:<code>`.
- **A trip is mapped** when it joins `trips.txt` and `trip_short_name` holds digits only. The joins:
  - `trip_id`: the feed's `trip_id` with the `trip_id` column.
  - `realtime_trip_id`: the feed's `trip_id` with the `realtime_trip_id` column.
  - `feed_realtime_trip_id`: the feed's own realtime trip ID with the `realtime_trip_id` column. This ID is field 1003 of the feed's trip descriptor, which is not in the GTFS-Realtime schema; the generated decoder drops it, so the analysis reads it from the raw bytes. What it is was inferred from its contents (`IFF:SPR:5889` next to the train number `5889`), not from a published definition.
  - `either`: any of the three.
- **A stop update has a station code** when its `stop_id` joins `stops.txt` and the row has a `zone_id` starting with `IFF:`.
- **Full key** = a mapped trip and a station code on the same stop update.
- **Station codes** are compared with the archive's station list (`stations-2023-09.csv`, column `code`) exactly, with a case-insensitive count beside it.
- **Train numbers** are compared with the archive's services file (`services-2026-10.csv.gz`, column `Service:Train number`).
- **Scope of "mapped":** this measures whether the archive key can be built from a live update. It does not check that an archive service row exists for the operating day: the archive month for these days is not published yet, so no live trip was matched to an archive row.

## By operating day

The static file is from 2026-12-02, so trips created after it appear as unmapped on later days.

| Operating day | Trips | Mapped | Share |
|---|---:|---:|---:|
| 2026-12-02 | 185 | 185 | 100.00% |
| 2026-12-03 | 6,316 | 6,227 | 98.59% |
| 2026-12-04 | 4,592 | 4,585 | 99.85% |
| 2026-12-06 | 1 | 0 | 0.00% |

## Why the rest does not map

**Trips (97 unmapped, all `no_trip_row`).** No row in `trips.txt` carries these IDs under either join. 89 are on 2026-12-03, 7 on 2026-12-04 and 1 on 2026-12-06. The most frequent, by stop updates:

| Trip ID | Stop updates |
|---|---:|
| `2026-12-03:IFF:SPR:306945` | 21 |
| `2026-12-03:IFF:SPR:306947` | 21 |
| `2026-12-03:IFF:SPR:306967` | 21 |
| `2026-12-03:IFF:IC:343014` | 19 |
| `2026-12-03:IFF:IC:303014` | 15 |
| `2026-12-03:IFF:SPR:306937` | 15 |
| `2026-12-03:IFF:SPR:306939` | 15 |
| `2026-12-03:IFF:SPR:306941` | 15 |
| `2026-12-03:IFF:IC:303658` | 14 |
| `2026-12-03:IFF:SPR:304333` | 14 |

These IDs use a different form from the mapped ones. A static file published after these trips were created could explain them; this was not tested, because no newer static file was downloaded.

**Stop updates without a station code (at least 1,330).**

| Reason | Stop updates |
|---|---:|
| No `stop_id` in the update (lower bound, see finding 6) | 1,086 |
| `stop_id` has no row in `stops.txt` | 244 |

The `stop_id` values with no row, by stop updates: `8000001` (71), `8841004` (42), `8843901` (42), `8846201` (42), `13150003` (26), `londs` (18), `4262827` (3).

## Findings

1. **Station-code case differs between the two sources.** The live codes (`IFF:ht`) are lower case and the archive's (`HT`) are upper case. Compared exactly, **0 of 528** live station codes are found in the archive's station list; ignoring case, 516 of 528 are found. The ERD already stores `gtfs_stop.station_code` upper-cased, so the join is expected to be made on the upper-cased code. The 12 codes with no match even then carry 223 stop updates (0.14%): `asch` (71), `kohl` (71), `kmb` (29), `bpaf` (17), `berhbt` (16), `geisl` (4), `lrw` (4), `rbb` (3), `decin` (2), `dresd` (2), `praha` (2), `usti` (2). Several look like stations outside the Netherlands; this was not checked.
2. **Two ways to join the trip ID, one that does not work.** The feed carries two trip IDs. The feed's `trip_id` joins the `trip_id` column, and the feed's own realtime trip ID joins the `realtime_trip_id` column, each for the same 10,997 of 11,094 trips. Comparing the feed's `trip_id` with the `realtime_trip_id` column matches none. A later design can use either ID. The second one is outside the GTFS-Realtime schema, so a decoder generated from that schema does not return it. A realtime trip ID is not unique in `trips.txt`: of the 7,703 IDs reached by the feed, 6,120 sit on more than one row (up to 82 rows for one ID), and no ID has rows with different train numbers.
3. **Key collisions exist on the live side.** 687 of 151,253 distinct keys (0.45%) are claimed by two different trips on the same operating day, train number and station code. These involve **54 distinct trips** (0.49% of 11,094), so the same pairs of trips collide at many stations. This is a live-side figure; the archive side of the ERD's duplicate-train-number question needs the archive load.
4. **One station code can come from many `stop_id` values.** 698 of 809 `IFF:` zones in `stops.txt` have more than one `stop_id`. The 153,286 stop updates with a full key have only 151,253 distinct keys; the 2,033 difference is collisions plus repeated stations within a trip, and was not split further.
5. **Train-number overlap is indicative only.** 7,545 of 7,703 train numbers of mapped trips (97.95%) occur in the October 2026 services file. The file is from another month, so an absent number does not prove a mismatch.
6. **Stop updates without a `stop_id` cannot be counted exactly.** The feed sends no `stop_sequence` (0 of 6,973,419 entries) and 223 trips carry entries with no `stop_id`; both counts come from a one-off pass over the raw snapshots, not from the analysis script. At least 1,086 distinct stop updates have no `stop_id`. A first version merged them into one per trip (223), which understated the total and put the full-key share at 99.25%; the corrected figure is at most 98.70%. The effect is 0.55 percentage points, and the result stays above the starting point.

## Limits

- 103 of about 144 possible snapshots, with gaps over the morning peak and part of the afternoon of the first day (see [Sample](#sample)).
- One day, a Thursday and Friday in December; no weekend, no holiday, no disruption day was chosen.
- Single static file, from one download (see [By operating day](#by-operating-day)).
- A first version of the analysis compared only the feed's `trip_id` with both columns and read no other ID. It reported the `realtime_trip_id` column as unusable. That result was wrong and was replaced by the `feed_realtime_trip_id` join.
- Stop updates are counted once each, so busy trips weigh by their number of stops, not by how often they changed.
- The number of stop updates without a `stop_id` is a lower bound (a count by position, not by identity), so every share of stop updates is an upper bound.
- The run does not test the join to archive rows, only to the archive's station list and train numbers.
- `unzip` was used to read the static file (marked `shortcut:` in the analysis script).

## Reproduce

```
npm install
export TRIPSIGHT_USER_AGENT='<name and contact URL of the project>'
node spikes/oq1-mapping/capture.mjs                 # 24 h, restartable
node spikes/oq1-mapping/analyze.mjs > .cache/result.json
node --test "spikes/oq1-mapping/*.test.mjs"         # no network
```

The raw snapshots and downloads stay in `.cache/` (ignored by git); only this summary is committed.
