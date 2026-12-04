// Reads .cache/ and prints the OQ-1 measurements as JSON. No network.
import { createReadStream, readdirSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createGunzip } from 'node:zlib';
import { parse } from 'csv-parse';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { buildStopIndex, buildTripIndex, collectSnapshot, newCollection, readRealtimeTripIds, summarize, tripRowIsNeeded } from './mapping.mjs';

const CACHE = new URL('../../.cache/', import.meta.url).pathname;
const SCHEDULE_CANCELED = GtfsRealtimeBindings.transit_realtime.TripDescriptor.ScheduleRelationship.CANCELED;

// shortcut: needs the system `unzip` and no zip package is chosen; upgrade to a zip package when the
// worker has to read the static GTFS file (System Design §5.3).
async function* zipRows(entry) {
  const child = spawn('unzip', ['-p', `${CACHE}gtfs-nl.zip`, entry], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exit = new Promise((resolve) => child.on('close', resolve));
  for await (const row of child.stdout.pipe(parse({ columns: true, relax_column_count: true }))) yield row;
  if ((await exit) !== 0) throw new Error(`unzip failed for ${entry}`);
}

const collection = newCollection();
const files = readdirSync(`${CACHE}feed`).filter((f) => f.endsWith('.pb')).sort();
for (const f of files) {
  const bytes = readFileSync(`${CACHE}feed/${f}`);
  const msg = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(bytes);
  const realtimeIds = readRealtimeTripIds(bytes); // the decoder drops this field
  const entities = msg.entity.map((e) => {
    const tu = e.tripUpdate;
    if (tu?.trip) {
      tu.trip.scheduleRelationship = tu.trip.scheduleRelationship === SCHEDULE_CANCELED ? 'CANCELED' : 'OTHER';
      tu.trip.realtimeTripId = realtimeIds.get(`${tu.trip.startDate}|${tu.trip.tripId}`);
    }
    return e;
  });
  collectSnapshot(collection, entities);
}

// Only trips the feed mentions are kept in memory; the index of every other trip is not needed.
const feedTripIds = new Set([...collection.trips.values()].map((t) => t.tripId));
const feedRealtimeTripIds = new Set([...collection.trips.values()].map((t) => t.realtimeTripId).filter(Boolean));
const tripRows = [];
for await (const r of zipRows('trips.txt')) {
  if (tripRowIsNeeded(r, feedTripIds, feedRealtimeTripIds)) tripRows.push(r);
}
const stopRows = [];
for await (const r of zipRows('stops.txt')) stopRows.push(r);

async function csvColumn(stream, column) {
  const values = new Set();
  for await (const row of stream.pipe(parse({ columns: true, relax_column_count: true }))) {
    if (!(column in row)) throw new Error(`Column "${column}" not found; the file format changed`);
    values.add(row[column]);
  }
  return values;
}
const archiveStations = await csvColumn(createReadStream(`${CACHE}stations-2023-09.csv`), 'code');
const archiveTrains = await csvColumn(createReadStream(`${CACHE}services-2026-10.csv.gz`).pipe(createGunzip()), 'Service:Train number');
const archiveTrainNumbers = new Set([...archiveTrains].map(Number));

const result = summarize(collection, {
  tripIndex: buildTripIndex(tripRows),
  stopIndex: buildStopIndex(stopRows),
  archiveStations,
  archiveTrainNumbers,
});
console.log(JSON.stringify({ snapshotFiles: files.length, ...result }, null, 2));
