import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import * as path from 'node:path';
import { startPostgis, type PostgisContainer } from '@tripsight/db/src/testing/postgis-container';

// `npm run test:integration` builds before Jest starts. The tests run the real process, because the criteria
// are about its exit code, its signals and what it writes to stdout.
const MAIN = path.join(__dirname, '../dist/main.js');
const FAKE_TOKEN = 'fake-token-for-redaction-test';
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

describe('api process', () => {
  let postgis: PostgisContainer;
  const started: AppProcess[] = [];

  async function startApi(
    overrides: Record<string, string | undefined> = {},
    nodeArgs: string[] = [],
  ): Promise<{
    app: AppProcess;
    port: number;
    metricsPort: number;
  }> {
    const port = await freePort();
    const metricsPort = await freePort();
    const env: Record<string, string | undefined> = {
      DATABASE_URL: postgis.ownDatabaseUrl,
      PORT: String(port),
      METRICS_PORT: String(metricsPort),
      LOG_LEVEL: 'info',
      ...overrides,
    };
    const app = new AppProcess(
      Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      nodeArgs,
    );
    started.push(app);
    return { app, port, metricsPort };
  }

  beforeAll(async () => {
    postgis = await startPostgis();
  }, 180_000);

  afterEach(() => {
    for (const app of started.splice(0)) app.signal('SIGKILL');
  });

  afterAll(async () => {
    await postgis.stop();
  });

  it('answers 200 on /health on PORT, and 404 on /metrics there', async () => {
    const { app, port } = await startApi();
    await app.waitFor('"msg":"api started"');

    const health = await fetch(`http://127.0.0.1:${String(port)}/health`);
    const metrics = await fetch(`http://127.0.0.1:${String(port)}/metrics`);

    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });
    expect(metrics.status).toBe(404);
  });

  it('serves the Prometheus default process metrics on METRICS_PORT', async () => {
    const { app, metricsPort } = await startApi();
    await app.waitFor('"msg":"api started"');

    const response = await fetch(`http://127.0.0.1:${String(metricsPort)}/metrics`);
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/plain; version=0\.0\.4/);
    expect(body).toMatch(/^# TYPE process_cpu_user_seconds_total counter$/m);
    expect(body).toMatch(/^process_resident_memory_bytes \d+/m);
  });

  it('logs JSON lines, a request ID per request and no trace of the authorization header value', async () => {
    const { app, port } = await startApi();
    await app.waitFor('"msg":"api started"');

    await fetch(`http://127.0.0.1:${String(port)}/health`, { headers: { authorization: `Bearer ${FAKE_TOKEN}` } });
    await app.waitFor('"msg":"request completed"');

    const lines = parsedLines(app);
    const request = lines.find((line) => line.msg === 'request completed')?.req as
      | { id: unknown; headers: Record<string, unknown> }
      | undefined;
    expect(request?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    // The header is logged, with its value replaced.
    expect(request?.headers.authorization).toBe('[Redacted]');
    expect(app.output).not.toContain(FAKE_TOKEN);
  });

  it('closes its connections and exits 0 on SIGTERM', async () => {
    const { app } = await startApi();
    await app.waitFor('"msg":"api started"');

    app.signal('SIGTERM');

    // An open pool or listener keeps the process alive: pg drops an idle client only after 10 s.
    expect(await app.exitWithin(5_000)).toEqual({ code: 0, signal: null });
  });

  it('exits 0 on a SIGTERM sent in the same tick as the start line', async () => {
    // The preload sends the signal inside the logger call that writes the line, so a handler installed after
    // that call cannot catch it.
    const { app } = await startApi({}, ['--require', path.join(__dirname, 'sigterm-on-started.cjs')]);

    expect(await app.exitWithin(10_000)).toEqual({ code: 0, signal: null });
    expect(app.output).toContain('"msg":"api started"');
  });

  it('exits non-zero and names a missing variable, in JSON and without printing any value', async () => {
    const databaseUrl = new URL(postgis.ownDatabaseUrl);
    databaseUrl.password = FAKE_PASSWORD;
    const { app } = await startApi({ PORT: undefined, DATABASE_URL: databaseUrl.toString() });

    expect(await app.exitWithin(10_000)).toEqual({ code: 1, signal: null });
    expect(app.output).toContain('PORT is required');
    expect(app.output).not.toContain(FAKE_PASSWORD);
    expect(parsedLines(app)).toHaveLength(1);
  });

  it('exits non-zero and names DATABASE_URL without printing it when it is malformed', async () => {
    const malformed = `mysql://tripsight:${FAKE_PASSWORD}@127.0.0.1/tripsight`;
    const { app } = await startApi({ DATABASE_URL: malformed });

    expect(await app.exitWithin(10_000)).toEqual({ code: 1, signal: null });
    expect(app.output).toContain('DATABASE_URL');
    expect(app.output).not.toContain(FAKE_PASSWORD);
  });

  it('exits non-zero at start when PostgreSQL is unreachable', async () => {
    const closed = await freePort();
    const { app } = await startApi({ DATABASE_URL: `postgres://tripsight:${FAKE_PASSWORD}@127.0.0.1:${String(closed)}/tripsight` });

    expect(await app.exitWithin(10_000)).toEqual({ code: 1, signal: null });
    expect(app.output).toContain('ECONNREFUSED');
    expect(app.output).not.toContain('api started');
    expect(app.output).not.toContain(FAKE_PASSWORD);
    expect(parsedLines(app).length).toBeGreaterThan(0);
  });
});
