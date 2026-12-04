// Downloads the reference files once and captures one feed snapshot every 10 minutes for 24 hours.
// Stop it and start it again at any time: state lives in .cache/state.json, and the interval
// between two feed requests is measured from the recorded time of the last request.
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { applyFeedResponse, buildFeedRequest, nextRequestAt } from './mapping.mjs';

const CACHE = new URL('../../.cache/', import.meta.url).pathname;
const WINDOW_MS = 24 * 3600_000;
const userAgent = process.env.TRIPSIGHT_USER_AGENT;

const FILES = {
  'gtfs-nl.zip': 'https://gtfs.ovapi.nl/nl/gtfs-nl.zip',
  'stations-2023-09.csv': 'https://opendata.rijdendetreinen.nl/public/stations/stations-2023-09.csv',
  'services-2026-10.csv.gz': 'https://opendata.rijdendetreinen.nl/public/services/services-2026-10.csv.gz',
};

const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`);
const statePath = `${CACHE}state.json`;
const loadState = () => (existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {});
const saveState = (s) => {
  writeFileSync(`${statePath}.tmp`, JSON.stringify(s, null, 2));
  renameSync(`${statePath}.tmp`, statePath);
};

async function downloadOnce(name, url) {
  const target = `${CACHE}${name}`;
  if (existsSync(target)) return log(`${name}: cached, not downloaded again`);
  const { headers } = buildFeedRequest({ userAgent });
  const part = `${target}.part`;
  const etagFile = `${part}.etag`;
  // Only a partial file with a recorded ETag can be resumed: the server replaces gtfs-nl.zip daily,
  // and a download that spans the swap would join two versions into a corrupt zip.
  const savedEtag = existsSync(etagFile) ? readFileSync(etagFile, 'utf8') : '';
  const have = savedEtag && existsSync(part) ? statSync(part).size : 0;
  // A byte range is of the encoded body, so a resumed request asks for no content encoding.
  const request = { 'User-Agent': headers['User-Agent'], 'Accept-Encoding': have ? 'identity' : 'gzip' };
  if (have) Object.assign(request, { Range: `bytes=${have}-`, 'If-Range': savedEtag });
  const res = await fetch(url, { headers: request });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  // A partial download never takes the final name, so a later run cannot mistake it for a complete file.
  // A 200 (Range ignored, or the file changed since the ETag) carries the whole file and replaces the partial one.
  const resumed = res.status === 206;
  if (!resumed) writeFileSync(etagFile, res.headers.get('etag') ?? '');
  log(`${name}: ${resumed ? `resuming at byte ${have}` : 'downloading from the start'}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(part, { flags: resumed ? 'a' : 'w' }));
  renameSync(part, target);
  rmSync(etagFile, { force: true });
  log(`${name}: downloaded`);
}

async function pollFeed(state) {
  const { url, headers } = buildFeedRequest({ userAgent, etag: state.etag });
  const res = await fetch(url, { headers });
  let next = applyFeedResponse(state, { status: res.status, etag: res.headers.get('etag') });
  if (res.status === 200) {
    const file = `${CACHE}feed/${new Date().toISOString().replace(/[:.]/g, '-')}.pb`;
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    log(`feed: 200, saved ${file}`);
  } else {
    log(`feed: ${res.status}`);
  }
  return next;
}

if (!userAgent) {
  console.error('Set TRIPSIGHT_USER_AGENT to the approved User-Agent value.');
  process.exit(1);
}
mkdirSync(`${CACHE}feed`, { recursive: true });
for (const [name, url] of Object.entries(FILES)) {
  for (let attempt = 1; ; attempt++) {
    try {
      await downloadOnce(name, url);
      break;
    } catch (err) {
      log(`${name}: attempt ${attempt} failed (${err.cause?.code ?? err.message})`);
      if (attempt === 20) throw err;
      await sleep(30_000);
    }
  }
}

// `download` mode fetches the reference files only, so a re-download never delays the feed polls of a running capture.
if (process.argv[2] === 'download') process.exit(0);

let state = loadState();
state.windowStart ??= Date.now();
saveState(state);
log(`window ${new Date(state.windowStart).toISOString()} to ${new Date(state.windowStart + WINDOW_MS).toISOString()}`);

while (Date.now() < state.windowStart + WINDOW_MS) {
  const at = nextRequestAt(state.lastRequestAt, Date.now());
  if (at >= state.windowStart + WINDOW_MS) break;
  if (at > Date.now()) await sleep(at - Date.now());
  // Recorded before the request, so a failed or interrupted request still counts toward the interval.
  state.lastRequestAt = Date.now();
  saveState(state);
  try {
    state = await pollFeed(state);
  } catch (err) {
    state.errors = (state.errors ?? 0) + 1;
    log(`feed: request failed (${err.cause?.code ?? err.name})`);
  }
  saveState(state);
}
log(`done: ${JSON.stringify({ snapshots: state.snapshots, notModified: state.notModified, errors: state.errors })}`);
