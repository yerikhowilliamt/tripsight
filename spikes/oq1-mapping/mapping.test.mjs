import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_FEED_INTERVAL_MS,
  buildFeedRequest,
  nextRequestAt,
  applyFeedResponse,
  buildTripIndex,
  buildStopIndex,
  mapTrip,
  mapStop,
  newCollection,
  collectSnapshot,
  readRealtimeTripIds,
  summarize,
  tripRowIsNeeded,
} from './mapping.mjs';

// Obviously fake contact URL: the real value is the owner's decision.
const UA = 'TripSight/0.1 (+https://example.invalid/tripsight)';

const trips = buildTripIndex([
  { trip_id: 'T1', trip_short_name: '2100', realtime_trip_id: 'R1' },
  { trip_id: 'T2', trip_short_name: '', realtime_trip_id: 'R2' },
  { trip_id: 'T3', trip_short_name: '2100', realtime_trip_id: 'R3' },
  { trip_id: 'T4', trip_short_name: '3300', realtime_trip_id: 'R4' },
  { trip_id: 'T5', trip_short_name: '3400', realtime_trip_id: '' },
]);
const stops = buildStopIndex([
  { stop_id: 'S1', zone_id: 'IFF:UT' },
  { stop_id: 'S2', zone_id: 'IFF:ASD' },
  { stop_id: 'S3', zone_id: '' },
]);
const archive = { archiveStations: new Set(['ut', 'asd']), archiveTrainNumbers: new Set([2100, 3300]) };

const entity = (tripId, startDate, stopIds, scheduleRelationship) => ({
  tripUpdate: {
    trip: { tripId, startDate, scheduleRelationship },
    stopTimeUpdate: stopIds.map((stopId) => ({ stopId })),
  },
});
const summary = (entities) => {
  const c = newCollection();
  collectSnapshot(c, entities);
  return summarize(c, { tripIndex: trips, stopIndex: stops, ...archive });
};

test('request carries the approved User-Agent', () => {
  assert.equal(buildFeedRequest({ userAgent: UA }).headers['User-Agent'], UA);
});

test('request without a User-Agent or with an email address is refused', () => {
  assert.throws(() => buildFeedRequest({}));
  assert.throws(() => buildFeedRequest({ userAgent: 'TripSight/0.1 (someone@example.invalid)' }));
});

test('accepts gzip', () => {
  assert.equal(buildFeedRequest({ userAgent: UA }).headers['Accept-Encoding'], 'gzip');
});

test('sends If-None-Match only after the first answer', () => {
  assert.equal('If-None-Match' in buildFeedRequest({ userAgent: UA }).headers, false);
  assert.equal(buildFeedRequest({ userAgent: UA, etag: '"abc"' }).headers['If-None-Match'], '"abc"');
});

test('never schedules under 600 s, including after restart', () => {
  assert.equal(MIN_FEED_INTERVAL_MS, 600_000);
  assert.equal(nextRequestAt(null, 5), 5);
  assert.equal(nextRequestAt(1_000, 1_000 + 1), 1_000 + 600_000);
  assert.equal(nextRequestAt(1_000, 1_000 + 700_000), 1_000 + 700_000);
});

test('counts 304 and keeps the ETag', () => {
  let s = applyFeedResponse({}, { status: 200, etag: '"a"' });
  s = applyFeedResponse(s, { status: 304 });
  assert.deepEqual(s, { snapshots: 1, etag: '"a"', notModified: 1 });
});

test('maps a stop update to a full key', () => {
  const r = summary([entity('T1', '20261203', ['S1'])]).byJoin.trip_id;
  assert.equal(r.stopUpdatesWithFullKey, 1);
  assert.equal(r.distinctKeys, 1);
});

test('trip without numeric train number is unmapped', () => {
  assert.deepEqual(mapTrip(trips, 'T2', 'trip_id'), { reason: 'no_numeric_train_number' });
  assert.deepEqual(mapTrip(trips, 'nope', 'trip_id'), { reason: 'no_trip_row' });
  const r = summary([entity('T2', '20261203', ['S1'])]).byJoin.trip_id;
  assert.equal(r.tripsMapped, 0);
  assert.deepEqual(r.topUnmappedTripIds, [['T2', 1]]);
});

test('stop without IFF zone is unmapped', () => {
  assert.deepEqual(mapStop(stops, 'S3'), { reason: 'no_iff_zone' });
  assert.deepEqual(mapStop(stops, 'S9'), { reason: 'no_stop_row' });
  assert.deepEqual(mapStop(stops, undefined), { reason: 'no_stop_id' });
  const r = summary([entity('T1', '20261203', ['S3'])]).byJoin.trip_id;
  assert.equal(r.stopUpdatesWithMappedStation, 0);
  assert.equal(r.stopUpdatesWithFullKey, 0);
});

test('counts two trips on one key as a collision', () => {
  const r = summary([entity('T1', '20261203', ['S1']), entity('T3', '20261203', ['S1'])]).byJoin.trip_id;
  assert.equal(r.collidingKeys, 1);
  assert.equal(r.tripsInCollidingKeys, 2);
  assert.equal(r.distinctKeys, 1);
});

test('same trip on another operating day is not a collision', () => {
  const r = summary([entity('T1', '20261203', ['S1']), entity('T3', '20261204', ['S1'])]).byJoin.trip_id;
  assert.equal(r.collidingKeys, 0);
});

test('counts a CANCELED trip', () => {
  const s = summary([entity('T1', '20261203', ['S1'], 'CANCELED'), entity('T4', '20261203', ['S1'], 'SCHEDULED')]);
  assert.equal(s.canceledTrips, 1);
  assert.equal(s.trips, 2);
});

test('same trip in two snapshots counts once', () => {
  const c = newCollection();
  collectSnapshot(c, [entity('T1', '20261203', ['S1'])]);
  collectSnapshot(c, [entity('T1', '20261203', ['S1', 'S2'])]);
  assert.equal(c.trips.size, 1);
  assert.equal(c.stopUpdates.size, 2);
});

test('operating day comes from start_date', () => {
  const s = summary([entity('T1', '20261203', ['S1']), entity('T1', '20261204', ['S1'])]);
  assert.deepEqual(Object.keys(s.byJoin.trip_id.byDate).sort(), ['20261203', '20261204']);
});

test('measures both joins', () => {
  const s = summary([entity('T1', '20261203', ['S1']), entity('R4', '20261203', ['S1'])]).byJoin;
  assert.equal(s.trip_id.tripsMapped, 1);
  assert.equal(s.realtime_trip_id.tripsMapped, 1);
  assert.equal(s.either.tripsMapped, 2);
});

test('station codes absent from the station list, exact and ignoring case', () => {
  const stops2 = buildStopIndex([{ stop_id: 'S1', zone_id: 'IFF:UT' }, { stop_id: 'S9', zone_id: 'IFF:ZZZ' }]);
  const c = newCollection();
  collectSnapshot(c, [entity('T1', '20261203', ['S1', 'S9'])]);
  const r = summarize(c, { tripIndex: trips, stopIndex: stops2, ...archive }).byJoin.trip_id;
  assert.equal(r.liveStationCodes, 2);
  assert.equal(r.liveStationCodesAbsentExact, 2);
  assert.equal(r.liveStationCodesAbsentIgnoringCase, 1);
});

test('train-number overlap with the archive', () => {
  const r = summary([entity('T1', '20261203', ['S1']), entity('T5', '20261203', ['S1'])]).byJoin.trip_id;
  assert.equal(r.liveTrainNumbers, 2);
  assert.equal(r.liveTrainNumbersInArchive, 1);
});

test('top ten unmapped IDs by frequency', () => {
  const stopIds = Array.from({ length: 12 }, (_, i) => `X${i}`);
  const c = newCollection();
  collectSnapshot(c, [entity('T1', '20261203', [...stopIds, 'X11'])]);
  collectSnapshot(c, [entity('T4', '20261203', ['X11'])]);
  const r = summarize(c, { tripIndex: trips, stopIndex: stops, ...archive }).byJoin.trip_id;
  assert.equal(r.topUnmappedStopIds.length, 10);
  assert.deepEqual(r.topUnmappedStopIds[0], ['X11', 2]);
});

test('two trips colliding at two stations count as two trips', () => {
  const r = summary([entity('T1', '20261203', ['S1', 'S2']), entity('T3', '20261203', ['S1', 'S2'])]).byJoin.trip_id;
  assert.equal(r.collidingKeys, 2);
  assert.equal(r.tripsInCollidingKeys, 2);
});

test("the feed's own realtime trip ID joins the realtime_trip_id column", () => {
  const e = { tripUpdate: { trip: { tripId: 'X9', startDate: '20261203', realtimeTripId: 'R4' }, stopTimeUpdate: [{ stopId: 'S1' }] } };
  const s = summary([e]).byJoin;
  assert.equal(s.trip_id.tripsMapped, 0);
  assert.equal(s.realtime_trip_id.tripsMapped, 0);
  assert.equal(s.feed_realtime_trip_id.tripsMapped, 1);
  assert.equal(s.either.tripsMapped, 1);
});

// Hand-built protobuf bytes: a decoder generated from the GTFS-Realtime schema would drop field 1003.
const varint = (n) => {
  const out = [];
  for (; n >= 0x80; n = Math.floor(n / 128)) out.push((n & 0x7f) | 0x80);
  return [...out, n];
};
const lengthDelimited = (field, bytes) => [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes];
const text = (s) => [...Buffer.from(s)];

test('reads field 1003 of TripDescriptor and skips trips without it', () => {
  const withId = [
    ...lengthDelimited(1, text('313310702')),
    ...lengthDelimited(3, text('20261203')),
    32, 0, // schedule_relationship: a varint field the reader must step over
    ...lengthDelimited(1003, [...lengthDelimited(1, text('IFF:SPR:5889')), ...lengthDelimited(2, text('5889'))]),
  ];
  const without = [...lengthDelimited(1, text('313310703')), ...lengthDelimited(3, text('20261203'))];
  const entityOf = (trip) => lengthDelimited(2, lengthDelimited(3, lengthDelimited(1, trip)));
  const feed = Uint8Array.from([...entityOf(withId), ...entityOf(without)]);
  assert.deepEqual(readRealtimeTripIds(feed), new Map([['20261203|313310702', 'IFF:SPR:5889']]));
});

test('lists station codes absent even ignoring case, with their stop updates', () => {
  const stops2 = buildStopIndex([
    { stop_id: 'S1', zone_id: 'IFF:ut' },
    { stop_id: 'S8', zone_id: 'IFF:zzz' },
    { stop_id: 'S9', zone_id: 'IFF:zzz' },
  ]);
  const c = newCollection();
  collectSnapshot(c, [entity('T1', '20261203', ['S1', 'S8']), entity('T4', '20261203', ['S9'])]);
  const r = summarize(c, { tripIndex: trips, stopIndex: stops2, ...archive }).byJoin.trip_id;
  assert.deepEqual(r.absentStationCodes, [['zzz', 2]]);
  assert.equal(r.stopUpdatesWithFullKey, 3);
  assert.equal(r.stopUpdatesWithFullKeyAndArchiveStation, 1);
});

const noId = (n) => Array.from({ length: n }, () => ({}));
const withNoStopId = (tripId, startDate, snapshotsOfCounts) => {
  const c = newCollection();
  for (const n of snapshotsOfCounts) {
    collectSnapshot(c, [{ tripUpdate: { trip: { tripId, startDate }, stopTimeUpdate: noId(n) } }]);
  }
  return c;
};

test('stop updates without a stop_id or stop_sequence are counted by position, per trip, as a lower bound', () => {
  // Three snapshots hold 2, 5 and 3 such entries: the trip has at least 5 distinct updates, not 1.
  const c = withNoStopId('T1', '20261203', [2, 5, 3]);
  collectSnapshot(c, [entity('T1', '20261203', ['S1'])]);
  const s = summarize(c, { tripIndex: trips, stopIndex: stops, ...archive });
  assert.equal(s.stopUpdatesWithoutStopId, 5);
  assert.equal(s.stopUpdates, 6);
  const r = s.byJoin.trip_id;
  assert.equal(r.stopUpdatesWithMappedTrip, 6);
  assert.equal(r.stopUpdatesWithFullKey, 1);
  assert.deepEqual(r.stopUnmappedReasons, { no_stop_id: 5 });
  assert.deepEqual(r.topUnmappedStopIds, [['(none)', 5]]);
});

test('a stop update without a stop_id but with a stop_sequence keeps its own identity', () => {
  const c = newCollection();
  collectSnapshot(c, [{ tripUpdate: { trip: { tripId: 'T1', startDate: '20261203' }, stopTimeUpdate: [{ stopSequence: 4 }, { stopSequence: 7 }] } }]);
  collectSnapshot(c, [{ tripUpdate: { trip: { tripId: 'T1', startDate: '20261203' }, stopTimeUpdate: [{ stopSequence: 7 }] } }]);
  assert.equal(c.stopUpdates.size, 2);
  assert.equal(c.unidentified.size, 0);
});

test('keeps the trips.txt rows a feed ID can reach, by either ID of the feed', () => {
  const feedTripIds = new Set(['A']);
  const feedRealtimeTripIds = new Set(['IFF:X:1']);
  assert.equal(tripRowIsNeeded({ trip_id: 'A', realtime_trip_id: '' }, feedTripIds, feedRealtimeTripIds), true);
  assert.equal(tripRowIsNeeded({ trip_id: 'B', realtime_trip_id: 'A' }, feedTripIds, feedRealtimeTripIds), true);
  assert.equal(tripRowIsNeeded({ trip_id: 'B', realtime_trip_id: 'IFF:X:1' }, feedTripIds, feedRealtimeTripIds), true);
  assert.equal(tripRowIsNeeded({ trip_id: 'B', realtime_trip_id: 'IFF:X:2' }, feedTripIds, feedRealtimeTripIds), false);
});

test('reports realtime_trip_id values that sit on several trips.txt rows', () => {
  const index = buildTripIndex([
    { trip_id: 'a', trip_short_name: '100', realtime_trip_id: 'R' },
    { trip_id: 'b', trip_short_name: '100', realtime_trip_id: 'R' },
    { trip_id: 'c', trip_short_name: '200', realtime_trip_id: 'Q' },
    { trip_id: 'd', trip_short_name: '300', realtime_trip_id: 'Q' },
    { trip_id: 'e', trip_short_name: '400', realtime_trip_id: '' },
  ]);
  const s = summarize(newCollection(), { tripIndex: index, stopIndex: stops, ...archive });
  assert.deepEqual(s.realtimeTripIdRows, { ids: 2, idsWithSeveralRows: 2, maxRowsPerId: 2, idsWithConflictingTrainNumber: 1 });
});
