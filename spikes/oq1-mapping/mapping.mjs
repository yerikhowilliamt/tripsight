// Pure functions of the OQ-1 spike (PRD OQ-1, System Design §5.2, §5.3). No network, no file access.

export const MIN_FEED_INTERVAL_MS = 600_000;
export const FEED_URL = 'https://gtfs.ovapi.nl/nl/trainUpdates.pb';
export const JOINS = ['trip_id', 'realtime_trip_id', 'either'];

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

// trips.txt rows → train number per trip_id and per realtime_trip_id.
export function buildTripIndex(rows) {
  const byTripId = new Map();
  const byRealtimeId = new Map();
  for (const r of rows) {
    byTripId.set(r.trip_id, r.trip_short_name);
    if (r.realtime_trip_id) byRealtimeId.set(r.realtime_trip_id, r.trip_short_name);
  }
  return { byTripId, byRealtimeId };
}

// stops.txt rows → zone_id per stop_id.
export function buildStopIndex(rows) {
  return new Map(rows.map((r) => [r.stop_id, r.zone_id]));
}

export function mapTrip(index, tripId, join) {
  const names = [];
  if (join !== 'realtime_trip_id' && index.byTripId.has(tripId)) names.push(index.byTripId.get(tripId));
  if (join !== 'trip_id' && index.byRealtimeId.has(tripId)) names.push(index.byRealtimeId.get(tripId));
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

export function newCollection() {
  return { trips: new Map(), stopUpdates: new Map() };
}

// Counts each trip and stop update once over the whole window. The operating day is the
// feed's start_date, never a date derived from a timestamp.
export function collectSnapshot(collection, entities) {
  for (const e of entities) {
    const tu = e.tripUpdate;
    if (!tu?.trip) continue;
    const { tripId, startDate, scheduleRelationship } = tu.trip;
    const tripKey = `${startDate}|${tripId}`;
    const canceled = scheduleRelationship === 'CANCELED' || scheduleRelationship === 3;
    if (!collection.trips.has(tripKey)) collection.trips.set(tripKey, { startDate, tripId, canceled });
    else if (canceled) collection.trips.get(tripKey).canceled = true;
    for (const stu of tu.stopTimeUpdate ?? []) {
      const stopId = stu.stopId || undefined;
      const suKey = `${tripKey}|${stopId ?? `seq${stu.stopSequence}`}`;
      if (!collection.stopUpdates.has(suKey)) {
        collection.stopUpdates.set(suKey, { startDate, tripId, stopId });
      }
    }
  }
}

function top(counter, n) {
  return [...counter].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);
}

function bump(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

// stationCodes (live) and archive station list are compared exactly; the case-insensitive
// count is reported beside it so a difference in letter case cannot hide a match.
export function summarize(collection, { tripIndex, stopIndex, archiveStations, archiveTrainNumbers }) {
  const trips = [...collection.trips.values()];
  const stopUpdates = [...collection.stopUpdates.values()];
  const archiveLower = new Set([...archiveStations].map((s) => s.toLowerCase()));
  const byJoin = {};

  for (const join of JOINS) {
    const tripMap = new Map(trips.map((t) => [`${t.startDate}|${t.tripId}`, mapTrip(tripIndex, t.tripId, join)]));
    const tripReasons = new Map();
    const unmappedTripIds = new Map();
    for (const t of trips) {
      const m = tripMap.get(`${t.startDate}|${t.tripId}`);
      if (m.reason) bump(tripReasons, m.reason);
    }
    const stopReasons = new Map();
    const unmappedStopIds = new Map();
    const keys = new Map();
    const stationCodes = new Set();
    let tripMappedStops = 0;
    let stationMappedStops = 0;
    let fullKeyStops = 0;
    for (const su of stopUpdates) {
      const tm = tripMap.get(`${su.startDate}|${su.tripId}`);
      const sm = mapStop(stopIndex, su.stopId);
      if (tm.trainNumber !== undefined) tripMappedStops++;
      else bump(unmappedTripIds, su.tripId);
      if (sm.stationCode !== undefined) {
        stationMappedStops++;
        stationCodes.add(sm.stationCode);
      } else {
        bump(stopReasons, sm.reason);
        bump(unmappedStopIds, su.stopId ?? '(none)');
      }
      if (tm.trainNumber !== undefined && sm.stationCode !== undefined) {
        fullKeyStops++;
        const key = `${su.startDate}|${tm.trainNumber}|${sm.stationCode}`;
        if (!keys.has(key)) keys.set(key, new Set());
        keys.get(key).add(su.tripId);
      }
    }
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
      stopUnmappedReasons: Object.fromEntries(stopReasons),
      distinctKeys: keys.size,
      collidingKeys: collisions.length,
      tripsInCollidingKeys: collisions.reduce((n, s) => n + s.size, 0),
      liveStationCodes: stationCodes.size,
      liveStationCodesAbsentExact: [...stationCodes].filter((c) => !archiveStations.has(c)).length,
      liveStationCodesAbsentIgnoringCase: [...stationCodes].filter((c) => !archiveLower.has(c.toLowerCase())).length,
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
    stopUpdates: stopUpdates.length,
    byJoin,
  };
}
