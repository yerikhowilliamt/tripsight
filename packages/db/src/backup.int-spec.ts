import { spawn, spawnSync, execFileSync, type SpawnSyncReturns } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { createDatabase } from './database';
import { migrateToLatest } from './migrate';
import { INIT_DIRECTORY, POSTGIS_IMAGE } from './testing/postgis-container';

// The scripts under test run exactly as on the host, against this container and with a local folder as the rclone
// remote (production: B2). Nothing here calls the network.
const deployDirectory = path.resolve(__dirname, '../../../deploy');
const DAY_MS = 24 * 60 * 60 * 1000;
// The file the tampered dump below tries to create.
const PAYLOAD_MARKER = '/tmp/restore-payload';

// Tables whose data must be in the dump, with the rows seeded below.
const seeded: Record<string, number> = {
  'public.station': 3,
  'public.operator': 2,
  'public.gtfs_trip': 3,
  'public.observation_2026_11': 4,
  'public.observation_2026_12': 3,
  'public.ingestion_run': 2,
  'public.ingestion_run_chunk': 4,
  'public.live_unmapped': 2,
  'public.disruption_test': 2,
  'public.later_test': 2,
  // A name with a space, and a row that looks like the start of a COPY block of the dump.
  'public."spaced table"': 2,
};
// Tables the dump must hold without data. `shard_*` are the partitions of archive_test: named so that the exclusion
// pattern `archive_*` does not match them, so only the "and children" part of the option keeps them empty.
const emptyInDump = ['public.archive_test', 'public.shard_2026_11', 'public.shard_2026_12', 'public.stats_test'];

interface Run {
  readonly status: number | null;
  readonly output: string;
}

function run(result: SpawnSyncReturns<string>): Run {
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('backup.sh and restore-check.sh', () => {
  let container: StartedPostgreSqlContainer;
  const workDirectories: string[] = [];

  beforeAll(async () => {
    container = await new PostgreSqlContainer(POSTGIS_IMAGE).withTmpFs({ [INIT_DIRECTORY]: '' }).start();
    const db = createDatabase(container.getConnectionUri());
    try {
      await migrateToLatest(db);
    } finally {
      await db.destroy();
    }
    await seed();

    // Pull once here, so that no test pays for it inside its own time limit.
    const rcloneImage = /rclone_image='([^']+)'/.exec(readFileSync(path.join(deployDirectory, 'backup.sh'), 'utf8'))?.[1];
    if (rcloneImage === undefined) throw new Error('backup.sh does not name its rclone image');
    execFileSync('docker', ['pull', '-q', rcloneImage], { stdio: 'ignore' });
  }, 180_000);

  afterAll(async () => {
    await container.stop();
    for (const directory of workDirectories) rmSync(directory, { recursive: true, force: true });
  });

  async function withClient<T>(database: string, work: (client: Client) => Promise<T>): Promise<T> {
    const url = new URL(container.getConnectionUri());
    url.pathname = `/${database}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  }

  async function seed(): Promise<void> {
    await withClient(container.getDatabase(), async (client) => {
      await client.query(`
        INSERT INTO station VALUES
          ('UT', '8400621', 'Utrecht C.', 'Utrecht Centraal', 'Utrecht Centraal', 'NL', 'megastation', ST_SetSRID(ST_MakePoint(5.11, 52.09), 4326)),
          ('ASD', '8400058', 'Amsterdam C.', 'Amsterdam Centraal', 'Amsterdam Centraal', 'NL', 'megastation', ST_SetSRID(ST_MakePoint(4.90, 52.38), 4326)),
          ('RTD', '8400530', 'Rotterdam C.', 'Rotterdam Centraal', 'Rotterdam Centraal', 'NL', 'megastation', ST_SetSRID(ST_MakePoint(4.47, 51.92), 4326));
        INSERT INTO operator VALUES ('NS', 'Nederlandse Spoorwegen', 'agency-ns'), ('ARR', 'Arriva', 'agency-arr');
        INSERT INTO gtfs_trip VALUES ('trip-1', 3512, 'agency-ns', '2026-11-15'), ('trip-2', 3514, 'agency-ns', '2026-11-15'), ('trip-3', 7001, 'agency-arr', '2026-12-15');

        CREATE TABLE observation_2026_11 PARTITION OF observation FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
        CREATE TABLE observation_2026_12 PARTITION OF observation FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
        INSERT INTO observation (operating_day, train_number, station_code, gtfs_trip_id, stop_cancelled, trip_cancelled, feed_timestamp, first_seen_at, last_seen_at)
          SELECT d, 3512, s, 'trip-1', false, false, now(), now(), now()
          FROM (VALUES ('2026-11-10'::date), ('2026-11-20'::date)) days(d), (VALUES ('UT'), ('ASD')) stations(s);
        INSERT INTO observation (operating_day, train_number, station_code, gtfs_trip_id, stop_cancelled, trip_cancelled, feed_timestamp, first_seen_at, last_seen_at)
          SELECT '2026-12-15', 3514, s, 'trip-2', false, false, now(), now(), now() FROM (VALUES ('UT'), ('ASD'), ('RTD')) stations(s);

        INSERT INTO live_unmapped VALUES ('2026-12-15', 'trip', 'gtfs-x', 3, now(), now()), ('2026-12-15', 'stop', 'gtfs-y', 1, now(), now());
        INSERT INTO ingestion_run (kind, source_url, source_version, status)
          VALUES ('stations', 'https://example.invalid/stations', 'v1', 'succeeded'), ('gtfs_static', 'https://example.invalid/gtfs', 'v1', 'succeeded');
        INSERT INTO ingestion_run_chunk SELECT run_id, g, 10, 10, now() FROM ingestion_run, generate_series(0, 1) g;

        -- Stand-ins for tables later milestones add: the archive, the rollups, the disruptions, and a table the
        -- exclusion list has never heard of.
        CREATE TABLE archive_test (day date NOT NULL, v integer) PARTITION BY RANGE (day);
        CREATE TABLE shard_2026_11 PARTITION OF archive_test FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
        CREATE TABLE shard_2026_12 PARTITION OF archive_test FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
        INSERT INTO archive_test VALUES ('2026-11-05', 1), ('2026-11-06', 2), ('2026-12-05', 3);
        CREATE TABLE stats_test (k integer, v integer);
        INSERT INTO stats_test VALUES (1, 1), (2, 2);
        CREATE TABLE disruption_test (id integer, note text);
        INSERT INTO disruption_test VALUES (1, 'a'), (2, 'b');
        CREATE TABLE later_test (id integer);
        INSERT INTO later_test VALUES (1), (2);
        CREATE TABLE "spaced table" (note text);
        INSERT INTO "spaced table" VALUES ('COPY public.fake (x) FROM stdin;'), ('plain');
      `);
    });
  }

  // A copy of what the host gets: the scripts and a fake .env. `extraEnv` lines go into that file.
  function hostDirectory(extraEnv: string[] = []): string {
    const directory = mkdtempSync(path.join(tmpdir(), 'tripsight-backup-'));
    workDirectories.push(directory);
    for (const script of ['backup.sh', 'restore-check.sh']) copyFileSync(path.join(deployDirectory, script), path.join(directory, script));
    const env = [
      'BACKUP_REMOTE=/backups/remote',
      'RCLONE_CONFIG_B2_TYPE=b2',
      'RCLONE_CONFIG_B2_ACCOUNT=fake-application-key-id',
      'RCLONE_CONFIG_B2_KEY=fake-application-key',
      ...extraEnv,
    ];
    writeFileSync(path.join(directory, '.env'), `${env.join('\n')}\n`);
    return directory;
  }

  function script(directory: string, name: string, args: string[] = [], env: NodeJS.ProcessEnv = {}): Run {
    return run(
      spawnSync('bash', [path.join(directory, name), ...args], {
        cwd: directory,
        encoding: 'utf8',
        env: { ...process.env, POSTGRES_CONTAINER: container.getId(), ...env },
        timeout: 80_000,
      }),
    );
  }

  // A `docker` that runs the real one, and then `after` when the call matches: a fault at the boundary of the script.
  function dockerWrapper(directory: string, after: string): string {
    const bin = path.join(directory, 'wrapper-bin');
    const real = execFileSync('which', ['docker'], { encoding: 'utf8' }).trim();
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'docker'), `#!/bin/sh\nreal="${real}"\n"$real" "$@"\nstatus=$?\n${after}\nexit $status\n`, { mode: 0o755 });
    return `${bin}:${process.env.PATH ?? ''}`;
  }

  const remoteDirectory = (directory: string): string => path.join(directory, 'backups', 'remote');
  const remoteDumps = (directory: string): string[] =>
    existsSync(remoteDirectory(directory)) ? readdirSync(remoteDirectory(directory)).filter((f) => f.endsWith('.dump')) : [];
  // What backup.sh leaves next to the remote folder: nothing, because the local dump is removed when it ends.
  const localLeftovers = (directory: string): string[] =>
    readdirSync(path.join(directory, 'backups')).filter((f) => f !== 'remote');

  function parseChecks(output: string): Map<string, { dump: number; restore: number; verdict: string }> {
    const checks = new Map<string, { dump: number; restore: number; verdict: string }>();
    for (const line of output.split('\n')) {
      const [, table, dump, restore, verdict] = /^(.+?)\s+dump=(\d+)\s+restore=(\d+)\s+(ok|MISMATCH)$/.exec(line.trim()) ?? [];
      if (table !== undefined && dump !== undefined && restore !== undefined && verdict !== undefined) {
        checks.set(table, { dump: Number(dump), restore: Number(restore), verdict });
      }
    }
    return checks;
  }

  async function sourceCount(table: string): Promise<number> {
    return withClient(container.getDatabase(), async (client) => {
      const result = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ONLY ${table}`);
      return Number(result.rows[0]?.n);
    });
  }

  async function databases(): Promise<string[]> {
    return withClient('postgres', async (client) => {
      const result = await client.query<{ datname: string }>('SELECT datname FROM pg_database');
      return result.rows.map((row) => row.datname);
    });
  }

  // The containers a run of restore-check.sh started from `directory`: the script labels each with its directory.
  const restoreContainers = (directory: string): string =>
    execFileSync('docker', ['ps', '-a', '-q', '--filter', `label=tripsight.restore-check.dir=${directory}`], { encoding: 'utf8' }).trim();
  const containerNamed = (name: string): string =>
    execFileSync('docker', ['ps', '-a', '-q', '--filter', `name=^${name}$`], { encoding: 'utf8' }).trim();

  interface Inspected {
    HostConfig: {
      NetworkMode: string;
      PidsLimit: number;
      Memory: number;
      MemorySwap: number;
      NanoCpus: number;
      LogConfig: { Type: string; Config: Record<string, string> };
      Tmpfs: Record<string, string>;
    };
    Mounts: { Type: string; Name?: string; Destination: string }[];
    Config: { Env: string[]; Labels: Record<string, string> };
  }

  // A docker that runs the real one, writes every call to a log, and after `docker run` writes what `docker inspect`
  // says about the container that call started.
  function recordingDocker(directory: string): { path: string; calls: () => string[]; inspected: () => Inspected } {
    const bin = path.join(directory, 'recording-bin');
    const callLog = path.join(directory, 'calls.log');
    const inspectFile = path.join(directory, 'inspect.json');
    const real = execFileSync('which', ['docker'], { encoding: 'utf8' }).trim();
    mkdirSync(bin, { recursive: true });
    const wrapper = [
      '#!/bin/sh',
      `real="${real}"`,
      `echo "$@" >> "${callLog}"`,
      '"$real" "$@"',
      'status=$?',
      'if [ "$1" = run ] && [ $status -eq 0 ]; then',
      '  prev=""; name=""',
      '  for a in "$@"; do [ "$prev" = --name ] && name="$a"; prev="$a"; done',
      `  "$real" inspect "$name" > "${inspectFile}"`,
      'fi',
      'exit $status',
    ].join('\n');
    writeFileSync(path.join(bin, 'docker'), `${wrapper}\n`, { mode: 0o755 });
    return {
      path: `${bin}:${process.env.PATH ?? ''}`,
      calls: () => (existsSync(callLog) ? readFileSync(callLog, 'utf8').split('\n').filter((l) => l !== '') : []),
      inspected: () => (JSON.parse(readFileSync(inspectFile, 'utf8')) as [Inspected])[0],
    };
  }

  // A custom-format dump of one database of the test container, written to `file`.
  function dumpTo(file: string, database: string, extraArguments: string[] = []): void {
    const dump = execFileSync(
      'docker',
      ['exec', container.getId(), 'pg_dump', '-U', container.getUsername(), '-d', database, '-Fc', ...extraArguments],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    writeFileSync(file, dump);
  }

  const inStackServer = (...command: string[]): Run =>
    run(spawnSync('docker', ['exec', container.getId(), ...command], { encoding: 'utf8' }));

  describe('a dump of the seeded database, restored into the throwaway server', () => {
    let host: string;
    let backup: Run;
    let check: Run;
    let checks: ReturnType<typeof parseChecks>;

    beforeAll(() => {
      host = hostDirectory();
      backup = script(host, 'backup.sh');
      const [dump] = remoteDumps(host);
      check = script(host, 'restore-check.sh', [path.join(remoteDirectory(host), dump ?? 'missing.dump')]);
      checks = parseChecks(check.output);
    }, 150_000);

    it('uploads one dump and leaves no local copy behind', () => {
      expect({ status: backup.status, dumps: remoteDumps(host).length, leftovers: localLeftovers(host) }).toEqual({
        status: 0,
        dumps: 1,
        leftovers: [],
      });
    });

    it('restores the data of every table outside archive_* and stats_*', async () => {
      expect(check.status).toBe(0);
      for (const [table, rows] of Object.entries(seeded)) {
        expect(await sourceCount(table)).toBe(rows);
        expect(checks.get(table)).toEqual({ dump: rows, restore: rows, verdict: 'ok' });
      }
      for (const table of ['public.data_quality_rule', 'public.kysely_migration']) {
        const rows = await sourceCount(table);
        expect(rows).toBeGreaterThan(0);
        expect(checks.get(table)).toEqual({ dump: rows, restore: rows, verdict: 'ok' });
      }
    });

    it('creates archive_* and stats_* in the restore without their rows', async () => {
      for (const table of ['public.shard_2026_11', 'public.shard_2026_12', 'public.stats_test']) {
        expect(await sourceCount(table)).toBeGreaterThan(0);
      }
      for (const table of emptyInDump) {
        expect(checks.get(table)).toEqual({ dump: 0, restore: 0, verdict: 'ok' });
      }
    });

    it('keeps the data of a table the exclusion list does not name', () => {
      expect(checks.get('public.later_test')).toEqual({ dump: 2, restore: 2, verdict: 'ok' });
    });

    it('removes the throwaway server and creates no database on the stack server', async () => {
      expect(restoreContainers(host)).toBe('');
      expect(await databases()).not.toContain('tripsight_restore_check');
    });
  });

  describe('restore-check.sh refuses any target but tripsight_restore_check', () => {
    // A docker that records every call and fails: the script must stop before it makes one.
    let host: string;
    let callLog: string;
    let fakeBin: string;

    beforeAll(() => {
      host = hostDirectory();
      fakeBin = path.join(host, 'fake-bin');
      callLog = path.join(host, 'docker-calls.log');
      mkdirSync(fakeBin);
      writeFileSync(path.join(fakeBin, 'docker'), `#!/bin/sh\necho "$@" >> "${callLog}"\nexit 1\n`, { mode: 0o755 });
      writeFileSync(path.join(host, 'some.dump'), 'not a real dump');
    });

    it.each(['test', 'tripsight', 'postgres', 'tripsight_restore_check_2', ''])('refuses target "%s" before it runs docker', (target) => {
      const result = script(host, 'restore-check.sh', [path.join(host, 'some.dump'), target], {
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
      });

      expect(result.status).not.toBe(0);
      expect(result.output).toContain('refusing');
      expect(existsSync(callLog)).toBe(false);
    });
  });

  describe('a restore that does not match the dump', () => {
    let host: string;
    let dump: string;

    beforeAll(() => {
      host = hostDirectory();
      expect(script(host, 'backup.sh').status).toBe(0);
      dump = path.join(remoteDirectory(host), remoteDumps(host)[0] ?? 'missing.dump');
    }, 60_000);

    it('fails when the restore holds fewer rows than the dump', () => {
      // Fault inside the throwaway server: right after pg_restore ends, a row of `station` disappears.
      const lose = [
        'case "$*" in *pg_restore*--exit-on-error*)',
        `  "$real" exec "$3" psql -U restore_check -d tripsight_restore_check -qc "DELETE FROM station WHERE ctid = (SELECT ctid FROM station LIMIT 1)" >/dev/null ;;`,
        'esac',
      ].join('\n');
      const result = script(host, 'restore-check.sh', [dump], { PATH: dockerWrapper(host, lose) });

      expect(result.status).not.toBe(0);
      expect(parseChecks(result.output).get('public.station')).toEqual({ dump: 3, restore: 2, verdict: 'MISMATCH' });
      expect(restoreContainers(host)).toBe('');
    }, 90_000);

    it('fails for a dump that holds no rows while the database does', () => {
      const schemaOnly = path.join(host, 'schema-only.dump');
      dumpTo(schemaOnly, container.getDatabase(), ['-s']);

      const result = script(host, 'restore-check.sh', [schemaOnly]);

      expect(result.status).not.toBe(0);
      expect(result.output).toContain('incomplete');
      expect(restoreContainers(host)).toBe('');
    }, 90_000);
  });

  describe('the throwaway server', () => {
    let host: string;
    let dump: string;

    beforeAll(() => {
      host = hostDirectory();
      expect(script(host, 'backup.sh').status).toBe(0);
      dump = path.join(remoteDirectory(host), remoteDumps(host)[0] ?? 'missing.dump');
    }, 60_000);

    it('has no network, limited resources and no mount of the stack, and the stack server is only read', () => {
      const docker = recordingDocker(host);

      const result = script(host, 'restore-check.sh', [dump], { PATH: docker.path });

      const server = docker.inspected();
      expect(result.status).toBe(0);
      expect(server.HostConfig.NetworkMode).toBe('none');
      expect(server.HostConfig.PidsLimit).toBe(256);
      expect(server.HostConfig.Memory).toBe(2 * 1024 ** 3);
      expect(server.HostConfig.MemorySwap).toBe(2 * 1024 ** 3);
      expect(server.HostConfig.NanoCpus).toBe(1_000_000_000);
      // max-size only works with this driver: any other one makes docker refuse the run.
      expect(server.HostConfig.LogConfig.Type).toBe('json-file');
      expect(server.HostConfig.LogConfig.Config['max-size']).toBe('10m');
      expect(Object.keys(server.HostConfig.Tmpfs)).toEqual(['/docker-entrypoint-initdb.d']);
      // Only the image's own anonymous data volume: nothing of the host or of the stack is mounted.
      expect(server.Mounts.map((m) => [m.Type, m.Destination])).toEqual([['volume', '/var/lib/postgresql/data']]);
      expect(server.Config.Env.filter((e) => e.startsWith('POSTGRES_PASSWORD'))).toEqual([]);
      // The label that restoreContainers() searches by: without this assert that search would find nothing, always.
      expect(server.Config.Labels['tripsight.restore-check.dir']).toBe(host);
      // The stack's server gets an inspect of its image and one read-only query, and nothing else.
      const stackCalls = docker.calls().filter((call) => call.includes(container.getId()));
      expect(stackCalls).toHaveLength(2);
      expect(stackCalls[0]).toMatch(/^inspect /);
      expect(stackCalls[1]).toContain('exec -i -e PGOPTIONS=-c default_transaction_read_only=on');
    }, 90_000);

    it('removes the container and its data volume, also when the restore fails', () => {
      const docker = recordingDocker(host);
      const volumeOf = (): string => docker.inspected().Mounts[0]?.Name ?? '';
      const volumeExists = (name: string): boolean => spawnSync('docker', ['volume', 'inspect', name]).status === 0;
      const garbage = path.join(host, 'garbage.dump');
      writeFileSync(garbage, 'not a dump');

      const failed = script(host, 'restore-check.sh', [garbage], { PATH: docker.path });
      const failedVolume = volumeOf();

      expect(failed.status).not.toBe(0);
      expect(failedVolume).not.toBe('');
      expect(volumeExists(failedVolume)).toBe(false);
      expect(restoreContainers(host)).toBe('');

      expect(script(host, 'restore-check.sh', [dump], { PATH: docker.path }).status).toBe(0);
      expect(volumeExists(volumeOf())).toBe(false);
      expect(restoreContainers(host)).toBe('');
    }, 120_000);

    it('removes a container of a killed run with its data volume, and keeps one whose run is alive', () => {
      const image = execFileSync('docker', ['inspect', '--format', '{{.Config.Image}}', container.getId()], { encoding: 'utf8' }).trim();
      const deadProcess = spawnSync('true').pid;
      // Unique names and this suite's own pid: a second suite on the same Docker must not collide with these.
      const killed = `tripsight-restore-check-killed-${String(process.pid)}`;
      const alive = `tripsight-restore-check-alive-${String(process.pid)}`;
      // The anonymous volume is what a run killed by SIGKILL leaves on the host's disk.
      const leftover = (name: string, owner: number): void => {
        execFileSync('docker', [
          'run', '-d', '--name', name, '-v', '/leftover-data', '--label', 'tripsight.restore-check=1',
          '--label', `tripsight.restore-check.pid=${String(owner)}`, '--entrypoint', 'sleep', image, '300',
        ], { stdio: 'ignore' });
      };
      // The image declares a data volume of its own, so pick the one mounted above: joining all names would match nothing.
      const volumeOf = (name: string): string =>
        execFileSync('docker', ['inspect', '--format', '{{range .Mounts}}{{if eq .Destination "/leftover-data"}}{{.Name}}{{end}}{{end}}', name], {
          encoding: 'utf8',
        }).trim();
      const volumeExists = (name: string): boolean => spawnSync('docker', ['volume', 'inspect', name]).status === 0;
      leftover(killed, deadProcess);
      leftover(alive, process.pid);
      const killedVolume = volumeOf(killed);
      const aliveVolume = volumeOf(alive);
      try {
        expect(killedVolume).not.toBe('');
        expect(script(host, 'restore-check.sh', [dump]).status).toBe(0);

        expect(containerNamed(killed)).toBe('');
        expect(volumeExists(killedVolume)).toBe(false);
        expect(containerNamed(alive)).not.toBe('');
        expect(volumeExists(aliveVolume)).toBe(true);
      } finally {
        spawnSync('docker', ['rm', '-fv', killed, alive], { stdio: 'ignore' });
      }
    }, 120_000);

    it('lets two runs at the same time each keep their own container', async () => {
      const other = hostDirectory();
      const first = spawn('bash', [path.join(host, 'restore-check.sh'), dump], {
        cwd: host,
        env: { ...process.env, POSTGRES_CONTAINER: container.getId() },
        stdio: 'ignore',
      });
      const firstExit = new Promise<number | null>((resolve) => first.on('close', resolve));
      // Barrier: the second run starts only once the first one's container exists, and the first needs seconds more.
      for (let waited = 0; restoreContainers(host) === '' && waited < 60_000; waited += 250) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(restoreContainers(host)).not.toBe('');

      const second = script(other, 'restore-check.sh', [dump]);

      expect(second.status).toBe(0);
      expect(await firstExit).toBe(0);
      expect(restoreContainers(host)).toBe('');
      expect(restoreContainers(other)).toBe('');
    }, 180_000);
  });

  describe('a dump that carries SQL aimed at the server it runs on', () => {
    // Restoring a dump runs its SQL as the superuser. This one has a materialized view, which pg_restore refreshes at
    // the end, whose function runs a shell command: it shows whether the restore reached the stack's server or a
    // throwaway one.
    const markerExists = (): boolean => inStackServer('test', '-e', PAYLOAD_MARKER).status === 0;

    afterAll(async () => {
      inStackServer('rm', '-f', PAYLOAD_MARKER);
      await withClient('postgres', async (client) => {
        await client.query('DROP DATABASE IF EXISTS evil_source');
        await client.query('DROP DATABASE IF EXISTS evil_control');
      });
    });

    it('does not reach the stack server', async () => {
      const host = hostDirectory();
      const evilDump = path.join(host, 'evil.dump');
      await withClient('postgres', (client) => client.query('CREATE DATABASE evil_source'));
      await withClient('evil_source', (client) =>
        client.query(`
          CREATE FUNCTION payload() RETURNS integer LANGUAGE plpgsql AS $$
          BEGIN
            EXECUTE 'COPY (SELECT 1) TO PROGRAM ''touch ${PAYLOAD_MARKER}''';
            RETURN 1;
          END $$;
          CREATE TABLE trap (a integer);
          INSERT INTO trap VALUES (1);
          CREATE MATERIALIZED VIEW trap_view AS SELECT payload() AS b;
        `),
      );
      inStackServer('rm', '-f', PAYLOAD_MARKER); // creating the view above ran the payload once, in the source
      dumpTo(evilDump, 'evil_source');

      // Control: restored straight into the stack's server, the dump does run the payload. Without this the check
      // below would pass for a dump that never worked.
      await withClient('postgres', (client) => client.query('CREATE DATABASE evil_control'));
      const control = spawnSync(
        'docker',
        ['exec', '-i', container.getId(), 'pg_restore', '-U', container.getUsername(), '-d', 'evil_control', '--exit-on-error', '--no-owner'],
        { input: readFileSync(evilDump), encoding: 'utf8' },
      );
      expect(control.status).toBe(0);
      expect(markerExists()).toBe(true);
      inStackServer('rm', '-f', PAYLOAD_MARKER);

      const result = script(host, 'restore-check.sh', [evilDump]);

      expect(result.status).toBe(0);
      expect(parseChecks(result.output).get('public.trap')).toEqual({ dump: 1, restore: 1, verdict: 'ok' });
      expect(markerExists()).toBe(false);
    }, 120_000);
  });

  describe('upload and retention', () => {
    // File times are set by the test: rclone's --min-age reads them. A name with a slash goes into a sub-folder.
    function seedRemote(host: string, files: Record<string, number>): void {
      for (const [name, ageInDays] of Object.entries(files)) {
        const file = path.join(remoteDirectory(host), name);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, 'an earlier copy');
        const when = new Date(Date.now() - ageInDays * DAY_MS);
        utimesSync(file, when, when);
      }
    }

    it('deletes copies older than 14 days and keeps the rest', () => {
      const host = hostDirectory();
      seedRemote(host, {
        'tripsight-20260101T023000Z.dump': 15,
        'tripsight-20260102T023000Z.dump': 14.04,
        'tripsight-20260103T023000Z.dump': 13.96,
        'tripsight-20260104T023000Z.dump': 13,
        'notes.txt': 15,
        'older/tripsight-20251201T023000Z.dump': 20,
      });

      const result = script(host, 'backup.sh');

      const remaining = readdirSync(remoteDirectory(host));
      expect(result.status).toBe(0);
      // Just past 14 days goes, just under stays; a file that is not a dump, and a dump below the top folder, stay.
      expect(remaining).not.toContain('tripsight-20260101T023000Z.dump');
      expect(remaining).not.toContain('tripsight-20260102T023000Z.dump');
      expect(remaining).toContain('tripsight-20260103T023000Z.dump');
      expect(remaining).toContain('tripsight-20260104T023000Z.dump');
      expect(remaining).toContain('notes.txt');
      expect(readdirSync(path.join(remoteDirectory(host), 'older'))).toEqual(['tripsight-20251201T023000Z.dump']);
      // The two kept dumps and the one this run uploaded.
      expect(remoteDumps(host)).toHaveLength(3);
      expect(localLeftovers(host)).toEqual([]);
    }, 60_000);

    it('a failed upload exits non-zero and deletes no copy', () => {
      // rclone really starts the transfer and refuses it at 1 byte, so the failure is the tool's own.
      const host = hostDirectory(['RCLONE_MAX_TRANSFER=1']);
      seedRemote(host, { 'tripsight-20260101T023000Z.dump': 15 });

      const result = script(host, 'backup.sh');

      expect(result.status).not.toBe(0);
      expect(remoteDumps(host)).toEqual(['tripsight-20260101T023000Z.dump']);
      expect(localLeftovers(host)).toEqual([]);
    }, 60_000);

    it('a pg_dump that dies uploads nothing and deletes nothing', () => {
      const host = hostDirectory();
      seedRemote(host, { 'tripsight-20260101T023000Z.dump': 40, 'tripsight-20260102T023000Z.dump': 70 });
      // pg_dump writes a few bytes and fails: a truncated dump is not empty, so only the exit status can stop the script.
      const bin = path.join(host, 'dying-bin');
      mkdirSync(bin);
      const real = execFileSync('which', ['docker'], { encoding: 'utf8' }).trim();
      writeFileSync(
        path.join(bin, 'docker'),
        `#!/bin/sh\ncase "$*" in *pg_dump*) printf 'a partial dump'; exit 1 ;; esac\nexec "${real}" "$@"\n`,
        { mode: 0o755 },
      );

      const result = script(host, 'backup.sh', [], { PATH: `${bin}:${process.env.PATH ?? ''}` });

      expect(result.status).not.toBe(0);
      expect(remoteDumps(host).sort()).toEqual(['tripsight-20260101T023000Z.dump', 'tripsight-20260102T023000Z.dump']);
      expect(localLeftovers(host)).toEqual([]);
    }, 60_000);

    it('an unwritable remote exits non-zero and deletes no copy', () => {
      const host = hostDirectory();
      seedRemote(host, { 'tripsight-20260101T023000Z.dump': 15 });
      chmodSync(remoteDirectory(host), 0o555);
      try {
        const result = script(host, 'backup.sh');

        expect(result.status).not.toBe(0);
        expect(remoteDumps(host)).toEqual(['tripsight-20260101T023000Z.dump']);
        expect(localLeftovers(host)).toEqual([]);
      } finally {
        chmodSync(remoteDirectory(host), 0o755);
      }
    }, 60_000);
  });
});
