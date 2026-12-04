import { sql, type Kysely } from 'kysely';
import type { MigrationProvider } from 'kysely/migration';
import { createDatabase } from './database';
import { main, migrateToLatest } from './migrate';
import { startPostgis, type PostgisContainer } from './testing/postgis-container';

async function withDatabase<T>(url: string, run: (db: Kysely<unknown>) => Promise<T>): Promise<T> {
  const db = createDatabase(url);
  try {
    return await run(db);
  } finally {
    await db.destroy();
  }
}

async function countRows(db: Kysely<unknown>, query: ReturnType<typeof sql<{ n: string }>>): Promise<number> {
  const { rows } = await query.execute(db);
  return Number(rows[0]?.n);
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

    expect(first.map((r) => r.status)).toEqual(['Success']);
    expect(second).toEqual([]);
    expect(exitCode).toBe(0);
    expect(recorded).toBe(1);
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

    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    let exitCode: number;
    let written: string;
    try {
      exitCode = await main({ DATABASE_URL: url }, provider);
      written = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
    } finally {
      stderr.mockRestore();
    }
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
});
