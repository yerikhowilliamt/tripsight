import { sql, type Insertable, type Kysely } from 'kysely';
import { createDatabase } from './database';
import { startPostgis, type PostgisContainer } from './testing/postgis-container';
import type { Database, ObservationTable } from './types';

const at = new Date('2026-12-15T08:00:00.000Z');

function observation(overrides: Partial<Insertable<ObservationTable>> = {}): Insertable<ObservationTable> {
  return {
    operating_day: '2026-12-15',
    train_number: 3512,
    station_code: 'UT',
    gtfs_trip_id: 'trip-1',
    stop_cancelled: false,
    trip_cancelled: false,
    feed_timestamp: at,
    first_seen_at: at,
    last_seen_at: at,
    ...overrides,
  };
}

describe('observation partitions', () => {
  let postgis: PostgisContainer;
  let db: Kysely<Database>;

  beforeAll(async () => {
    postgis = await startPostgis();
  }, 180_000);

  afterAll(async () => {
    await postgis.stop();
  });

  beforeEach(async () => {
    db = createDatabase(await postgis.createDatabase());
  });

  afterEach(async () => {
    await db.destroy();
  });

  // Partitions are created by the monthly maintenance job, which does not exist yet: the test makes its own.
  async function createDecember2026(): Promise<void> {
    await sql`CREATE TABLE observation_2026_12 PARTITION OF observation
      FOR VALUES FROM ('2026-12-01') TO ('2027-01-01')`.execute(db);
  }

  function insert(rows: Insertable<ObservationTable> | Insertable<ObservationTable>[]) {
    return db.insertInto('observation').values(rows).execute();
  }

  it('rejects a row when no partition exists', async () => {
    await expect(insert(observation())).rejects.toMatchObject({ code: '23514' });
  });

  it("stores rows of a month's first and last day in that month's partition", async () => {
    await createDecember2026();

    await insert([observation({ operating_day: '2026-12-01' }), observation({ operating_day: '2026-12-31' })]);
    const { rows } = await sql<{ partition: string; operating_day: string }>`
      SELECT tableoid::regclass::text AS partition, operating_day FROM observation ORDER BY operating_day`.execute(db);

    expect(rows).toEqual([
      { partition: 'observation_2026_12', operating_day: '2026-12-01' },
      { partition: 'observation_2026_12', operating_day: '2026-12-31' },
    ]);
  });

  it.each(['2026-11-30', '2027-01-01'])('rejects a row of %s, just outside the only partition', async (day) => {
    await createDecember2026();

    await expect(insert(observation({ operating_day: day }))).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects a second row with the same operating day, train number and station', async () => {
    await createDecember2026();
    await insert(observation());

    await expect(insert(observation({ gtfs_trip_id: 'trip-2' }))).rejects.toMatchObject({ code: '23505' });
  });

  it('accepts rows that differ only in station or only in train number', async () => {
    await createDecember2026();

    await insert([observation(), observation({ station_code: 'ASD' }), observation({ train_number: 3514 })]);
    const stored = await db.selectFrom('observation').select(['train_number', 'station_code']).execute();

    expect(stored).toHaveLength(3);
  });
});
