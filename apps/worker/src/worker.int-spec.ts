import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { createDatabase } from '@tripsight/db';
import { startPostgis, type PostgisContainer } from '@tripsight/db/src/testing/postgis-container';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { sql } from 'kysely';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

// `npm run test:integration` builds before Jest starts. The tests run the real process, because the criteria
// are about its exit code, its signals and what it writes to stdout.
const MAIN = path.join(__dirname, '../dist/main.js');
// The same image as docker-compose.yml, pinned by digest.
const REDIS_IMAGE = 'redis:7@sha256:6b645a37f49b0546582468706b32e71a8b7fbb5ba4583d0f9e27a8004716b738';
const FAKE_PASSWORD = 'fake-secret-password-123';

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

class AppProcess {
  output = '';
  readonly exited: Promise<Exit>;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly changes = new EventEmitter();

  constructor(env: Record<string, string>, nodeArgs: string[] = []) {
    this.child = spawn(process.execPath, [...nodeArgs, MAIN], { env: { PATH: process.env.PATH ?? '', ...env } });
    const collect = (chunk: Buffer): void => {
      this.output += chunk.toString();
      this.changes.emit('change');
    };
    this.child.stdout.on('data', collect);
    this.child.stderr.on('data', collect);
    this.exited = new Promise((resolve) => {
      this.child.once('exit', (code, signal) => {
        resolve({ code, signal });
        this.changes.emit('change');
      });
    });
  }

  get lines(): string[] {
    return this.output.split('\n').filter((line) => line !== '');
  }

  async waitFor(text: string, ms = 20_000): Promise<void> {
    const signal = AbortSignal.timeout(ms);
    while (!this.output.includes(text)) {
      if (this.child.exitCode !== null || this.child.signalCode !== null) {
        throw new Error(`exited before writing ${text}:\n${this.output}`);
      }
      try {
        await once(this.changes, 'change', { signal });
      } catch {
        throw new Error(`no ${text} within ${String(ms)} ms:\n${this.output}`);
      }
    }
  }

  async exitWithin(ms: number): Promise<Exit> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`still running ${String(ms)} ms later:\n${this.output}`));
      }, ms);
    });
    try {
      return await Promise.race([this.exited, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  signal(name: NodeJS.Signals): void {
    this.child.kill(name);
  }
}

// A port nothing listens on: free when this returns. Also used as a closed port to point a URL at.
async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

function parsedLines(app: AppProcess): Record<string, unknown>[] {
  return app.lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('worker process', () => {
  let postgis: PostgisContainer;
  let redis: StartedTestContainer;
  let redisUrl: string;
  const started: AppProcess[] = [];

  async function startWorker(
    overrides: Record<string, string | undefined> = {},
    nodeArgs: string[] = [],
  ): Promise<{ app: AppProcess; metricsPort: number }> {
    const metricsPort = await freePort();
    const env: Record<string, string | undefined> = {
      // Migrated: the start-up job writes to it. A test that overrides DATABASE_URL is about the start itself.
      DATABASE_URL: overrides.DATABASE_URL ?? (await postgis.createDatabase()),
      REDIS_URL: redisUrl,
      METRICS_PORT: String(metricsPort),
      LOG_LEVEL: 'info',
      ...overrides,
    };
    const app = new AppProcess(
      Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      nodeArgs,
    );
    started.push(app);
    return { app, metricsPort };
  }

  beforeAll(async () => {
    [postgis, redis] = await Promise.all([
      startPostgis(),
      new GenericContainer(REDIS_IMAGE)
        .withExposedPorts(6379)
        .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
        .start(),
    ]);
    redisUrl = `redis://${redis.getHost()}:${String(redis.getMappedPort(6379))}`;
  }, 180_000);

  afterEach(() => {
    for (const app of started.splice(0)) app.signal('SIGKILL');
  });

  afterAll(async () => {
    await Promise.all([postgis.stop(), redis.stop()]);
  });

  it('answers 200 on /health and serves the Prometheus default process metrics on METRICS_PORT', async () => {
    const { app, metricsPort } = await startWorker();
    await app.waitFor('"msg":"worker started"');

    const health = await fetch(`http://127.0.0.1:${String(metricsPort)}/health`);
    const metrics = await fetch(`http://127.0.0.1:${String(metricsPort)}/metrics`);
    const body = await metrics.text();

    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });
    expect(metrics.status).toBe(200);
    expect(metrics.headers.get('content-type')).toMatch(/^text\/plain; version=0\.0\.4/);
    expect(body).toMatch(/^# TYPE process_cpu_user_seconds_total counter$/m);
    expect(body).toMatch(/^process_resident_memory_bytes \d+/m);
  });

  it('writes its log as JSON lines', async () => {
    const { app } = await startWorker();
    await app.waitFor('"msg":"worker started"');

    expect(parsedLines(app).map((line) => line.msg)).toContain('worker started');
  });

  it('closes its connections and exits 0 on SIGTERM', async () => {
    const { app } = await startWorker();
    await app.waitFor('"msg":"worker started"');

    app.signal('SIGTERM');

    // An open pool, Redis client or listener keeps the process alive; a Redis connection never times out.
    expect(await app.exitWithin(5_000)).toEqual({ code: 0, signal: null });
  });

  it('exits 0 on a SIGTERM sent in the same tick as the start line', async () => {
    // The preload sends the signal inside the logger call that writes the line, so a handler installed after
    // that call cannot catch it.
    const { app } = await startWorker({}, ['--require', path.join(__dirname, 'sigterm-on-started.cjs')]);

    expect(await app.exitWithin(10_000)).toEqual({ code: 0, signal: null });
    expect(app.output).toContain('"msg":"worker started"');
  });

  it('exits non-zero and names a missing variable, in JSON and without printing any value', async () => {
    const databaseUrl = new URL(postgis.ownDatabaseUrl);
    databaseUrl.password = FAKE_PASSWORD;
    const { app } = await startWorker({ REDIS_URL: undefined, DATABASE_URL: databaseUrl.toString() });

    expect(await app.exitWithin(10_000)).toEqual({ code: 1, signal: null });
    expect(app.output).toContain('REDIS_URL is required');
    expect(app.output).not.toContain(FAKE_PASSWORD);
    expect(parsedLines(app)).toHaveLength(1);
  });

  it('exits non-zero at start when PostgreSQL is unreachable', async () => {
    const closed = await freePort();
    const { app } = await startWorker({ DATABASE_URL: `postgres://tripsight:${FAKE_PASSWORD}@127.0.0.1:${String(closed)}/tripsight` });

    expect(await app.exitWithin(10_000)).toEqual({ code: 1, signal: null });
    expect(app.output).toContain('ECONNREFUSED');
    expect(app.output).not.toContain('worker started');
    expect(app.output).not.toContain(FAKE_PASSWORD);
    expect(parsedLines(app).length).toBeGreaterThan(0);
  });

  async function eventually(check: () => Promise<boolean>, what: string, ms = 20_000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`${what} not true within ${String(ms)} ms`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  it("creates this month's and the next month's observation partitions at start", async () => {
    const databaseUrl = await postgis.createDatabase();
    const { app } = await startWorker({ DATABASE_URL: databaseUrl });
    await app.waitFor('"msg":"observation partitions ensured');

    const db = createDatabase(databaseUrl);
    try {
      const { rows } = await sql<{ name: string }>`
        SELECT inhrelid::regclass::text AS name FROM pg_inherits
        WHERE inhparent = 'observation'::regclass ORDER BY 1`.execute(db);
      const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' })
        .format(new Date())
        .split('-')
        .map(Number) as [number, number];
      const name = (y: number, m: number): string => `observation_${String(y)}_${String(m).padStart(2, '0')}`;
      expect(rows.map((row) => row.name)).toEqual([
        name(year, month),
        month === 12 ? name(year + 1, 1) : name(year, month + 1),
      ]);
    } finally {
      await db.destroy();
    }
  });

  it('serves the queue gauges and the job duration of the maintenance queue after one job', async () => {
    // Its own Redis database: the counts below are exact, so no job of another test may be in it.
    const { app, metricsPort } = await startWorker({ REDIS_URL: `${redisUrl}/7` });
    await app.waitFor('"msg":"observation partitions ensured');
    const metricsUrl = `http://127.0.0.1:${String(metricsPort)}/metrics`;
    let body = '';

    // The job logs before BullMQ marks it completed, so the gauges settle a moment after the log line.
    await eventually(async () => {
      body = await (await fetch(metricsUrl)).text();
      return (
        /^queue_job_duration_seconds_count\{queue="maintenance"\} 1$/m.test(body) &&
        /^queue_jobs\{queue="maintenance",state="active"\} 0$/m.test(body)
      );
    }, 'a settled queue');

    // Nothing waits or failed; the one delayed job is the scheduler's next run.
    expect(body).toMatch(/^queue_jobs\{queue="maintenance",state="waiting"\} 0$/m);
    expect(body).toMatch(/^queue_jobs\{queue="maintenance",state="failed"\} 0$/m);
    expect(body).toMatch(/^queue_jobs\{queue="maintenance",state="delayed"\} 1$/m);
    expect(body).toMatch(/^queue_job_failures_total\{queue="maintenance"\} 0$/m);
  });

  it('stores one daily scheduler at 01:00 UTC, however many workers start', async () => {
    // Its own Redis database, so that no job or scheduler of another test is in it.
    const url = `${redisUrl}/4`;
    const first = await startWorker({ REDIS_URL: url });
    await first.app.waitFor('"msg":"observation partitions ensured');
    const second = await startWorker({ REDIS_URL: url });
    // Not the job's log line: the first worker may take the second one's start-up job. The scheduler is upserted
    // during start, before this line.
    await second.app.waitFor('"msg":"worker started"');

    // BullMQ does not close a connection it was lent.
    const connection = new Redis(url, { maxRetriesPerRequest: null });
    const reader = new Queue('maintenance', { connection });
    try {
      const schedulers = await reader.getJobSchedulers();
      expect(schedulers).toHaveLength(1);
      expect(schedulers[0]).toMatchObject({ key: 'observation-partitions', pattern: '0 1 * * *', tz: 'UTC' });
      // The stored pattern must also produce the next run: one pending job, due at 01:00 UTC within a day.
      const delayed = await reader.getDelayed();
      expect(delayed).toHaveLength(1);
      const due = new Date((delayed[0]?.timestamp ?? 0) + (delayed[0]?.delay ?? 0));
      expect([due.getUTCHours(), due.getUTCMinutes(), due.getUTCSeconds()]).toEqual([1, 0, 0]);
      expect(due.getTime()).toBeGreaterThan(Date.now());
      expect(due.getTime()).toBeLessThanOrEqual(Date.now() + 24 * 3600 * 1000);
    } finally {
      await reader.close();
      await connection.quit();
    }
  });

  it('counts a failed attempt of the job and keeps the worker running', async () => {
    const databaseUrl = await postgis.createDatabase();
    const db = createDatabase(databaseUrl);
    try {
      // Without the parent table the job cannot create a partition, whatever the date.
      await sql`DROP TABLE observation`.execute(db);
    } finally {
      await db.destroy();
    }
    const { app, metricsPort } = await startWorker({ DATABASE_URL: databaseUrl, REDIS_URL: `${redisUrl}/5` });
    await app.waitFor('job ensure-observation-partitions failed');

    const body = await (await fetch(`http://127.0.0.1:${String(metricsPort)}/metrics`)).text();

    expect(body).toMatch(/^queue_job_failures_total\{queue="maintenance"\} 1$/m);
    // The attempt will be retried, and a retried attempt still has a duration ("per attempt").
    expect(body).toMatch(/^queue_job_duration_seconds_count\{queue="maintenance"\} 1$/m);
    expect((await fetch(`http://127.0.0.1:${String(metricsPort)}/health`)).status).toBe(200);
  });

  it('lets the job that is running finish and commit before it exits 0 on SIGTERM', async () => {
    const databaseUrl = await postgis.createDatabase();
    const holder = createDatabase(databaseUrl);
    const observer = createDatabase(databaseUrl);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    // The same lock key as ensureObservationPartitions: while it is held, the start-up job waits inside the
    // database, active and unfinished.
    const holding = holder.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('observation_partitions'))`.execute(trx);
      locked();
      await held;
    });
    try {
      await isLocked;
      const { app } = await startWorker({ DATABASE_URL: databaseUrl, REDIS_URL: `${redisUrl}/6` });
      await app.waitFor('"msg":"worker started"');
      // Barrier: the job is queued on the lock, so it is running.
      await eventually(async () => {
        const { rows } = await sql<{ n: string }>`
          SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`.execute(observer);
        return Number(rows[0]?.n) > 0;
      }, 'the job waiting for the lock');

      app.signal('SIGTERM');
      release();
      await holding;

      expect(await app.exitWithin(10_000)).toEqual({ code: 0, signal: null });
      expect(app.output).toContain('observation partitions ensured, created: observation_');
      const { rows } = await sql<{ n: string }>`
        SELECT count(*) AS n FROM pg_inherits WHERE inhparent = 'observation'::regclass`.execute(observer);
      expect(Number(rows[0]?.n)).toBe(2);
    } finally {
      release();
      await holding.catch(() => undefined);
      await Promise.all([holder.destroy(), observer.destroy()]);
    }
  });

  it('keeps answering /metrics and /health while Redis is down', async () => {
    const ownRedis = await new GenericContainer(REDIS_IMAGE)
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();
    try {
      const { app, metricsPort } = await startWorker({
        REDIS_URL: `redis://${ownRedis.getHost()}:${String(ownRedis.getMappedPort(6379))}`,
      });
      await app.waitFor('"msg":"observation partitions ensured');
      await ownRedis.stop();

      // A hung scrape ends in the abort, which fails the test; no other check is a timer.
      const signal = AbortSignal.timeout(10_000);
      const metrics = await fetch(`http://127.0.0.1:${String(metricsPort)}/metrics`, { signal });
      const body = await metrics.text();
      const health = await fetch(`http://127.0.0.1:${String(metricsPort)}/health`, { signal });

      expect(metrics.status).toBe(200);
      expect(body).toMatch(/^process_resident_memory_bytes \d+/m);
      expect(body).not.toMatch(/^queue_jobs\{/m);
      expect(health.status).toBe(200);
    } finally {
      await ownRedis.stop().catch(() => undefined);
    }
  });

  it('bounds a scrape while Redis is frozen, and serves the queue series again once it recovers', async () => {
    const ownRedis = await new GenericContainer(REDIS_IMAGE)
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();
    const docker = (command: 'pause' | 'unpause'): Promise<unknown> =>
      promisify(execFile)('docker', [command, ownRedis.getId()]);
    let paused = false;
    try {
      const { app, metricsPort } = await startWorker({
        REDIS_URL: `redis://${ownRedis.getHost()}:${String(ownRedis.getMappedPort(6379))}`,
      });
      await app.waitFor('"msg":"observation partitions ensured');
      const metricsUrl = `http://127.0.0.1:${String(metricsPort)}/metrics`;

      // Paused, Redis keeps its connections open but answers nothing, so the connection stays ready and only the
      // time limit on the counts can end the scrape. A hung scrape ends in the abort, which fails the test.
      await docker('pause');
      paused = true;
      const frozen = await fetch(metricsUrl, { signal: AbortSignal.timeout(10_000) });
      const frozenBody = await frozen.text();
      expect(frozen.status).toBe(200);
      expect(frozenBody).toMatch(/^process_resident_memory_bytes \d+/m);
      expect(frozenBody).not.toMatch(/^queue_jobs\{/m);

      await docker('unpause');
      paused = false;
      await eventually(
        async () => /^queue_jobs\{queue="maintenance",state="waiting"\} \d+$/m.test(await (await fetch(metricsUrl)).text()),
        'the queue series after Redis recovered',
      );
    } finally {
      if (paused) await docker('unpause').catch(() => undefined);
      await ownRedis.stop().catch(() => undefined);
    }
  });

  it('exits non-zero at start when Redis is unreachable', async () => {
    const closed = await freePort();
    const { app } = await startWorker({ REDIS_URL: `redis://127.0.0.1:${String(closed)}` });

    expect(await app.exitWithin(10_000)).toEqual({ code: 1, signal: null });
    expect(app.output).toContain('ECONNREFUSED');
    expect(app.output).not.toContain('worker started');
    expect(parsedLines(app).length).toBeGreaterThan(0);
  });
});
