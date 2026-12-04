import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import * as path from 'node:path';
import { startPostgis, type PostgisContainer } from '@tripsight/db/src/testing/postgis-container';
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
      DATABASE_URL: postgis.ownDatabaseUrl,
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

  it('exits non-zero at start when Redis is unreachable', async () => {
    const closed = await freePort();
    const { app } = await startWorker({ REDIS_URL: `redis://127.0.0.1:${String(closed)}` });

    expect(await app.exitWithin(10_000)).toEqual({ code: 1, signal: null });
    expect(app.output).toContain('ECONNREFUSED');
    expect(app.output).not.toContain('worker started');
    expect(parsedLines(app).length).toBeGreaterThan(0);
  });
});
