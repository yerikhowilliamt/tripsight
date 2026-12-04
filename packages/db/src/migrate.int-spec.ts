import { sql, type Kysely } from 'kysely';
import type { MigrationProvider } from 'kysely/migration';
import { createDatabase } from './database';
import { main, migrateToLatest } from './migrate';
import { startPostgis, type PostgisContainer } from './testing/postgis-container';
import type { Database } from './types';

async function withDatabase<T>(url: string, run: (db: Kysely<Database>) => Promise<T>): Promise<T> {
  const db = createDatabase(url);
  try {
    return await run(db);
  } finally {
    await db.destroy();
  }
}

async function countRows(db: Kysely<Database>, query: ReturnType<typeof sql<{ n: string }>>): Promise<number> {
  const { rows } = await query.execute(db);
  return Number(rows[0]?.n);
}

/** Runs the command with a failing provider and returns its exit code and what it wrote to stderr. */
async function runCapturingStderr(url: string, provider: MigrationProvider): Promise<{ exitCode: number; written: string }> {
  const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const exitCode = await main({ DATABASE_URL: url }, provider);
    return { exitCode, written: stderr.mock.calls.map(([chunk]) => String(chunk)).join('') };
  } finally {
    stderr.mockRestore();
  }
}

describe('migration runner', () => {
  let postgis: PostgisContainer;

  beforeAll(async () => {
    postgis = await startPostgis();
  }, 180_000);

  afterAll(async () => {
    await postgis.stop();
  });

  it('applies the postgis migration to a database that has no extension yet', async () => {
    const url = await postgis.createDatabase({ migrate: false });
    const extensions = sql<{ n: string }>`SELECT count(*) AS n FROM pg_extension WHERE extname = 'postgis'`;

    const before = await withDatabase(url, (db) => countRows(db, extensions));
    const exitCode = await main({ DATABASE_URL: url });
    const after = await withDatabase(url, async (db) => ({
      extensions: await countRows(db, extensions),
      version: (await sql<{ v: string }>`SELECT postgis_version() AS v`.execute(db)).rows[0]?.v,
    }));

    expect(before).toBe(0);
    expect(exitCode).toBe(0);
    expect(after.extensions).toBe(1);
    expect(after.version).toMatch(/^3\.5/);
  });

  it('applies nothing on a second run and exits 0', async () => {
    const url = await postgis.createDatabase({ migrate: false });

    const first = await withDatabase(url, (db) => migrateToLatest(db));
    const second = await withDatabase(url, (db) => migrateToLatest(db));
    const exitCode = await main({ DATABASE_URL: url });
    const recorded = await withDatabase(url, (db) =>
      countRows(db, sql<{ n: string }>`SELECT count(*) AS n FROM kysely_migration`),
    );

    expect(first.length).toBeGreaterThan(0);
    expect(new Set(first.map((r) => r.status))).toEqual(new Set(['Success']));
    expect(second).toEqual([]);
    expect(exitCode).toBe(0);
    expect(recorded).toBe(first.length);
  });

  it('fails the run, names the failing migration, exits non-zero and records nothing when a migration throws', async () => {
    const url = await postgis.createDatabase({ migrate: false });
    const provider: MigrationProvider = {
      getMigrations: () =>
        Promise.resolve({
          '001_creates_a_table': {
            up: async (db: Kysely<unknown>) => {
              await sql`CREATE TABLE migration_marker (id integer)`.execute(db);
            },
          },
          '002_throws': {
            up: () => Promise.reject(new Error('boom')),
          },
        }),
    };

    const { exitCode, written } = await runCapturingStderr(url, provider);
    const state = await withDatabase(url, async (db) => ({
      recorded: await countRows(db, sql<{ n: string }>`SELECT count(*) AS n FROM kysely_migration`),
      marker: await countRows(
        db,
        sql<{ n: string }>`SELECT count(*) AS n FROM information_schema.tables WHERE table_name = 'migration_marker'`,
      ),
    }));

    expect(exitCode).toBe(1);
    expect(written).toContain('002_throws');
    expect(state.recorded).toBe(0);
    expect(state.marker).toBe(0);
  });

  it('logs the SQLSTATE and detail of a migration that fails in the database', async () => {
    const url = await postgis.createDatabase({ migrate: false });
    const provider: MigrationProvider = {
      getMigrations: () =>
        Promise.resolve({
          '001_duplicate_key': {
            up: async (db: Kysely<unknown>) => {
              await sql`CREATE TABLE migration_marker (id integer PRIMARY KEY)`.execute(db);
              await sql`INSERT INTO migration_marker VALUES (1), (1)`.execute(db);
            },
          },
        }),
    };

    const { exitCode, written } = await runCapturingStderr(url, provider);

    expect(exitCode).toBe(1);
    expect(JSON.parse(written)).toEqual({
      event: 'migration_failed',
      message: expect.stringContaining('001_duplicate_key') as string,
      code: '23505',
      detail: 'Key (id)=(1) already exists.',
    });
  });
});
