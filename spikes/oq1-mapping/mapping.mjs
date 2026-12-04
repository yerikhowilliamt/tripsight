// Pure functions of the OQ-1 spike (PRD OQ-1, System Design §5.2, §5.3). No network, no file access.

export const MIN_FEED_INTERVAL_MS = 600_000;
export const FEED_URL = 'https://gtfs.ovapi.nl/nl/trainUpdates.pb';
// Each join names what the feed's ID is compared with. `trip_id` and `realtime_trip_id` compare the
// feed's trip_id with that column of trips.txt. `feed_realtime_trip_id` compares the feed's own
// realtime trip ID (field 1003 of TripDescriptor, outside the GTFS-Realtime schema) with the
// realtime_trip_id column. `either` maps a trip if any of the three does.
export const JOINS = ['trip_id', 'realtime_trip_id', 'feed_realtime_trip_id', 'either'];

// The contact URL is an input, never a default: the rules forbid a personal name or email in it.
export function buildFeedRequest({ userAgent, etag }) {
  if (!userAgent || userAgent.includes('@')) {
    throw new Error('A User-Agent without an email address is required');
  }
  const headers = { 'User-Agent': userAgent, 'Accept-Encoding': 'gzip' };
  if (etag) headers['If-None-Match'] = etag;
  return { url: FEED_URL, headers };
}

// Based on the recorded time of the last request, so a restart cannot shorten the interval.
export function nextRequestAt(lastRequestAt, now) {
  if (lastRequestAt == null) return now;
  return Math.max(now, lastRequestAt + MIN_FEED_INTERVAL_MS);
}

export function applyFeedResponse(state, { status, etag }) {
  const next = { ...state };
  if (status === 304) {
    next.notModified = (state.notModified ?? 0) + 1;
  } else if (status === 200) {
    next.snapshots = (state.snapshots ?? 0) + 1;
    next.etag = etag ?? state.etag;
  } else {
    next.errors = (state.errors ?? 0) + 1;
  }
  return next;
}

// trips.txt rows → train number per trip_id and per realtime_trip_id. A realtime_trip_id can sit on
// several rows, so the row count per ID and the IDs whose rows disagree on the train number are kept.
export function buildTripIndex(rows) {
  const byTripId = new Map();
  const byRealtimeId = new Map();
  const realtimeRows = new Map();
  const conflictingRealtimeIds = new Set();
  for (const r of rows) {
    byTripId.set(r.trip_id, r.trip_short_name);
    if (!r.realtime_trip_id) continue;
    if (byRealtimeId.has(r.realtime_trip_id) && byRealtimeId.get(r.realtime_trip_id) !== r.trip_short_name) {
      conflictingRealtimeIds.add(r.realtime_trip_id);
    }
    byRealtimeId.set(r.realtime_trip_id, r.trip_short_name);
    realtimeRows.set(r.realtime_trip_id, (realtimeRows.get(r.realtime_trip_id) ?? 0) + 1);
  }
  return { byTripId, byRealtimeId, realtimeRows, conflictingRealtimeIds };
}

// Keeps only the trips.txt rows a feed ID can reach, so the whole file never sits in memory.
export function tripRowIsNeeded(row, feedTripIds, feedRealtimeTripIds) {
  return feedTripIds.has(row.trip_id) || feedTripIds.has(row.realtime_trip_id) || feedRealtimeTripIds.has(row.realtime_trip_id);
}

// stops.txt rows → zone_id per stop_id.
export function buildStopIndex(rows) {
  return new Map(rows.map((r) => [r.stop_id, r.zone_id]));
}

export function mapTrip(index, tripId, join, realtimeTripId) {
  const uses = (j) => join === j || join === 'either';
  const names = [];
  if (uses('trip_id') && index.byTripId.has(tripId)) names.push(index.byTripId.get(tripId));
  if (uses('realtime_trip_id') && index.byRealtimeId.has(tripId)) names.push(index.byRealtimeId.get(tripId));
  if (uses('feed_realtime_trip_id') && index.byRealtimeId.has(realtimeTripId)) names.push(index.byRealtimeId.get(realtimeTripId));
  if (names.length === 0) return { reason: 'no_trip_row' };
  const name = names.find((n) => /^\d+$/.test(n ?? ''));
  if (name === undefined) return { reason: 'no_numeric_train_number' };
  return { trainNumber: Number(name) };
}

export function mapStop(stopIndex, stopId) {
  if (!stopId) return { reason: 'no_stop_id' };
  if (!stopIndex.has(stopId)) return { reason: 'no_stop_row' };
  const zone = stopIndex.get(stopId);
  if (!/^IFF:.+/.test(zone ?? '')) return { reason: 'no_iff_zone' };
  return { stationCode: zone.slice(4) };
}

// The length-delimited fields of one protobuf message, as [field number, bytes].
function* lengthDelimitedFields(buf) {
  let i = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0, byte = 0x80; byte & 0x80; shift += 7) {
      byte = buf[i++];
      value += (byte & 0x7f) * 2 ** shift;
    }
    return value;
  };
  while (i < buf.length) {
    const tag = varint();
    const wireType = tag & 7;
    if (wireType === 0) varint();
    else if (wireType === 1) i += 8;
    else if (wireType === 5) i += 4;
    else if (wireType === 2) {
      const length = varint();
      yield [tag >>> 3, buf.subarray(i, i + length)];
      i += length;
    } else throw new Error(`Unsupported protobuf wire type ${wireType}`);
  }
}

// The feed's own realtime trip ID is field 1003 of TripDescriptor, which is not in the GTFS-Realtime
// schema, so the generated decoder drops it. Its meaning is inferred from its contents (sub-field 1
// holds an `IFF:...` ID), not from a published definition. Returns `start_date|trip_id` → ID.
export function readRealtimeTripIds(feed) {
  const text = (bytes) => new TextDecoder().decode(bytes);
  const ids = new Map();
  for (const [entityField, entity] of lengthDelimitedFields(feed)) {
    if (entityField !== 2) continue; // FeedMessage.entity
    for (const [updateField, update] of lengthDelimitedFields(entity)) {
      if (updateField !== 3) continue; // FeedEntity.trip_update
      for (const [tripField, trip] of lengthDelimitedFields(update)) {
        if (tripField !== 1) continue; // TripUpdate.trip
        let tripId;
        let startDate;
        let realtimeTripId;
        for (const [field, value] of lengthDelimitedFields(trip)) {
          if (field === 1) tripId = text(value);
          else if (field === 3) startDate = text(value);
          else if (field === 1003) {
            for (const [subField, id] of lengthDelimitedFields(value)) if (subField === 1) realtimeTripId = text(id);
          }
        }
        if (realtimeTripId) ids.set(`${startDate}|${tripId}`, realtimeTripId);
      }
    }
  }
  return ids;
}

export function newCollection() {
  return { trips: new Map(), stopUpdates: new Map(), unidentified: new Map() };
}

// Counts each trip and stop update once over the whole window. The operating day is the
// feed's start_date, never a date derived from a timestamp.
// A stop update with neither a stop_id nor a stop_sequence has no identity (the real feed sends no
// stop_sequence), so it is counted by position: the most such entries one snapshot holds for the trip.
// That is a lower bound of the distinct updates, so a share whose numerator holds none of them is an upper bound.
export function collectSnapshot(collection, entities) {
  for (const e of entities) {
    const tu = e.tripUpdate;
    if (!tu?.trip) continue;
    const { tripId, startDate, scheduleRelationship, realtimeTripId } = tu.trip;
    const tripKey = `${startDate}|${tripId}`;
    const canceled = scheduleRelationship === 'CANCELED' || scheduleRelationship === 3;
    if (!collection.trips.has(tripKey)) collection.trips.set(tripKey, { startDate, tripId, realtimeTripId, canceled });
    else if (canceled) collection.trips.get(tripKey).canceled = true;
    let withoutIdentity = 0;
    for (const stu of tu.stopTimeUpdate ?? []) {
      const stopId = stu.stopId || undefined;
      if (!stopId && !stu.stopSequence) {
        withoutIdentity++;
        continue;
      }
      const suKey = `${tripKey}|${stopId ?? `seq${stu.stopSequence}`}`;
      if (!collection.stopUpdates.has(suKey)) {
        collection.stopUpdates.set(suKey, { startDate, tripId, stopId });
      }
    }
    if (withoutIdentity > (collection.unidentified.get(tripKey) ?? 0)) collection.unidentified.set(tripKey, withoutIdentity);
  }
}

function top(counter, n) {
  return [...counter].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);
}

function bump(map, key, by = 1) {
  map.set(key, (map.get(key) ?? 0) + by);
}

// stationCodes (live) and archive station list are compared exactly; the case-insensitive
// count is reported beside it so a difference in letter case cannot hide a match.
export function summarize(collection, { tripIndex, stopIndex, archiveStations, archiveTrainNumbers }) {
  const trips = [...collection.trips.values()];
  const stopUpdates = [...collection.stopUpdates.values()];
  const archiveLower = new Set([...archiveStations].map((s) => s.toLowerCase()));
  const withoutStopId = [...collection.unidentified.values()].reduce((a, b) => a + b, 0);
  const byJoin = {};

  for (const join of JOINS) {
    const tripMap = new Map(trips.map((t) => [`${t.startDate}|${t.tripId}`, mapTrip(tripIndex, t.tripId, join, t.realtimeTripId)]));
    const tripReasons = new Map();
    const unmappedTripIds = new Map();
    for (const t of trips) {
      const m = tripMap.get(`${t.startDate}|${t.tripId}`);
      if (m.reason) bump(tripReasons, m.reason);
    }
    const stopReasons = new Map();
    const unmappedStopIds = new Map();
    const keys = new Map();
    const stationCounts = new Map();
    let tripMappedStops = 0;
    let stationMappedStops = 0;
    let fullKeyStops = 0;
    let fullKeyStopsInArchive = 0;
    for (const su of stopUpdates) {
      const tm = tripMap.get(`${su.startDate}|${su.tripId}`);
      const sm = mapStop(stopIndex, su.stopId);
      if (tm.trainNumber !== undefined) tripMappedStops++;
      else bump(unmappedTripIds, su.tripId);
      if (sm.stationCode !== undefined) {
        stationMappedStops++;
        bump(stationCounts, sm.stationCode);
      } else {
        bump(stopReasons, sm.reason);
        bump(unmappedStopIds, su.stopId ?? '(none)');
      }
      if (tm.trainNumber !== undefined && sm.stationCode !== undefined) {
        fullKeyStops++;
        if (archiveLower.has(sm.stationCode.toLowerCase())) fullKeyStopsInArchive++;
        const key = `${su.startDate}|${tm.trainNumber}|${sm.stationCode}`;
        if (!keys.has(key)) keys.set(key, new Set());
        keys.get(key).add(`${su.startDate}|${su.tripId}`);
      }
    }
    for (const [tripKey, n] of collection.unidentified) {
      if (tripMap.get(tripKey).trainNumber !== undefined) tripMappedStops += n;
      else bump(unmappedTripIds, collection.trips.get(tripKey).tripId, n);
      bump(stopReasons, 'no_stop_id', n);
      bump(unmappedStopIds, '(none)', n);
    }
    const absentIgnoringCase = new Map([...stationCounts].filter(([c]) => !archiveLower.has(c.toLowerCase())));
    const collisions = [...keys.values()].filter((s) => s.size >= 2);
    const mappedTrains = new Set([...tripMap.values()].filter((m) => m.trainNumber !== undefined).map((m) => m.trainNumber));
    const byDate = {};
    for (const t of trips) {
      const d = (byDate[t.startDate] ??= { trips: 0, mapped: 0 });
      d.trips++;
      if (tripMap.get(`${t.startDate}|${t.tripId}`).trainNumber !== undefined) d.mapped++;
    }
    byJoin[join] = {
      tripsMapped: trips.filter((t) => tripMap.get(`${t.startDate}|${t.tripId}`).trainNumber !== undefined).length,
      tripUnmappedReasons: Object.fromEntries(tripReasons),
      stopUpdatesWithMappedTrip: tripMappedStops,
      stopUpdatesWithMappedStation: stationMappedStops,
      stopUpdatesWithFullKey: fullKeyStops,
      stopUpdatesWithFullKeyAndArchiveStation: fullKeyStopsInArchive,
      stopUnmappedReasons: Object.fromEntries(stopReasons),
      distinctKeys: keys.size,
      collidingKeys: collisions.length,
      // Distinct trips: a pair of trips that collide at many stations is two trips, not one per key.
      tripsInCollidingKeys: new Set(collisions.flatMap((s) => [...s])).size,
      liveStationCodes: stationCounts.size,
      liveStationCodesAbsentExact: [...stationCounts.keys()].filter((c) => !archiveStations.has(c)).length,
      liveStationCodesAbsentIgnoringCase: absentIgnoringCase.size,
      absentStationCodes: top(absentIgnoringCase, absentIgnoringCase.size),
      liveTrainNumbers: mappedTrains.size,
      liveTrainNumbersInArchive: [...mappedTrains].filter((n) => archiveTrainNumbers.has(n)).length,
      topUnmappedTripIds: top(unmappedTripIds, 10),
      topUnmappedStopIds: top(unmappedStopIds, 10),
      byDate,
    };
  }

  return {
    trips: trips.length,
    canceledTrips: trips.filter((t) => t.canceled).length,
    // A lower bound: see collectSnapshot. A share whose numerator holds none of these updates is therefore an upper bound.
    stopUpdates: stopUpdates.length + withoutStopId,
    stopUpdatesWithoutStopId: withoutStopId,
    realtimeTripIdRows: {
      ids: tripIndex.realtimeRows.size,
      idsWithSeveralRows: [...tripIndex.realtimeRows.values()].filter((n) => n > 1).length,
      maxRowsPerId: Math.max(0, ...tripIndex.realtimeRows.values()),
      idsWithConflictingTrainNumber: tripIndex.conflictingRealtimeIds.size,
    },
    byJoin,
  };
}
