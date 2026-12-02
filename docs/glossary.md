# TripSight

TripSight measures how punctual Dutch rail services are, from the official archive and from its own capture of the live feed. These are the words the project uses for that domain. Code, documents and the dashboard use them with exactly these meanings.

## Language

### Network

**Station**:
A railway station, identified by its station code (for example `UT`), with a name, a country and a location.
_Avoid_: Stop (that is a call at a station), halte, stop area

**Operator**:
A company that runs train services, such as NS, Arriva, DB or Keolis.
_Avoid_: Company, carrier, agency (except when quoting the GTFS field)

### Services and stops

**Operating Day**:
The date a service belongs to: the day of its first scheduled departure, even when the service runs past midnight.
_Avoid_: Service date, calendar date, travel date

**Service**:
One run of a train number on one Operating Day.
_Avoid_: Trip, train, ride, journey

**Stop**:
A Service's scheduled call at one Station, with planned arrival and departure times, their delays, cancellation states and platforms.
_Avoid_: Call, stop time, halt

**Delay**:
The difference between the actual and the planned time of an arrival or a departure at a Stop, positive when late.
_Avoid_: Lateness, deviation

**On Time**:
A Stop whose arrival Delay is under 5 minutes, or whose departure Delay is, at a Service's first Stop; a cancelled Stop is never On Time.
_Avoid_: Punctual (except for the overall percentage), on schedule

**Cancellation**:
A Service that does not run at all or does not run in part, or a single Stop that is not served.
_Avoid_: Skip, drop, removal

**Disruption**:
A recorded incident on the network, with a cause, the Stations it affected, and its start and end.
_Avoid_: Incident, outage, storing

### Sources of truth

**Archive Record**:
A Stop as recorded in the official published archive; the authoritative version of that Stop.
_Avoid_: Historical row, official data

**Observation**:
The latest state of a Stop as TripSight captured it from the live feed; provisional until the archive covers its Operating Day.
_Avoid_: Live record, snapshot, realtime row

**Provisional**:
Describes a figure computed from Observations because the archive does not cover its Operating Day yet.
_Avoid_: Preliminary, estimated, temporary

**Reconciliation**:
The comparison of one month of Observations with the Archive Records of that month, classifying every Stop as matched, missing in live, missing in archive, or a delay mismatch.
_Avoid_: Validation, diff, audit

### Data handling

**Data Quality Flag**:
A mark on a Stop that breaks a written data-quality rule, naming the rule; flagged Stops are kept but left out of statistics.
_Avoid_: Error, invalid row, bad data

**Ingestion Run**:
One load of one unit of source data, such as one archive file or one day's static timetable, with its own status.
_Avoid_: Import, sync, job (a job is a queue mechanism, not this concept)
