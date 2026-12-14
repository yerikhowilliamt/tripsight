import { sql, type Insertable, type Kysely } from 'kysely';
import { createDatabase } from './database';
import { ensureObservationPartitions } from './partitions';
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

  // The tests outside the ensureObservationPartitions block make their own partition, so that they test only routing.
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

  describe('ensureObservationPartitions', () => {
    interface Partition {
      name: string;
      bounds: string;
    }

    async function partitions(): Promise<Partition[]> {
      const { rows } = await sql<Partition>`
        SELECT c.relname AS name, pg_get_expr(c.relpartbound, c.oid) AS bounds
        FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
        WHERE i.inhparent = 'observation'::regclass ORDER BY c.relname`.execute(db);
      return rows;
    }

    it('creates the current and the next month on 2026-12-14', async () => {
      const created = await ensureObservationPartitions(db, '2026-12-14');

      expect(created).toEqual(['observation_2026_12', 'observation_2027_01']);
      expect(await partitions()).toEqual([
        { name: 'observation_2026_12', bounds: "FOR VALUES FROM ('2026-12-01') TO ('2027-01-01')" },
        { name: 'observation_2027_01', bounds: "FOR VALUES FROM ('2027-01-01') TO ('2027-02-01')" },
      ]);
    });

    it('has January on 2026-12-31', async () => {
      await ensureObservationPartitions(db, '2026-12-31');

      expect((await partitions()).map((p) => p.name)).toContain('observation_2027_01');
    });

    it('a second run creates nothing and fails nothing', async () => {
      await ensureObservationPartitions(db, '2026-12-14');

      expect(await ensureObservationPartitions(db, '2026-12-14')).toEqual([]);
      expect(await partitions()).toHaveLength(2);
    });

    it('creates only the month that is missing', async () => {
      await createDecember2026();

      expect(await ensureObservationPartitions(db, '2026-12-14')).toEqual(['observation_2027_01']);
    });

    it('still rejects a row two months ahead', async () => {
      await ensureObservationPartitions(db, '2026-12-14');

      await expect(insert(observation({ operating_day: '2027-02-01' }))).rejects.toMatchObject({ code: '23514' });
    });

    it('crosses the year on 2027-12-15', async () => {
      await ensureObservationPartitions(db, '2027-12-15');

      expect(await partitions()).toEqual([
        { name: 'observation_2027_12', bounds: "FOR VALUES FROM ('2027-12-01') TO ('2028-01-01')" },
        { name: 'observation_2028_01', bounds: "FOR VALUES FROM ('2028-01-01') TO ('2028-02-01')" },
      ]);
    });

    it.each(['2026-12', '14-12-2026', '2026-13-01', '2026-02-30', "2026-12-14'; DROP TABLE observation; --", ''])(
      'rejects the malformed date %j before any SQL runs',
      async (today) => {
        await expect(ensureObservationPartitions(db, today)).rejects.toThrow(/YYYY-MM-DD/);
        expect(await partitions()).toEqual([]);
      },
    );

    it('a second caller waits for the first and then creates nothing', async () => {
      const lockWaiters = async (): Promise<number> => {
        const { rows } = await sql<{ n: string }>`
          SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`.execute(db);
        return Number(rows[0]?.n);
      };
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let inside!: () => void;
      const firstIsInside = new Promise<void>((resolve) => {
        inside = resolve;
      });

      // The first caller has created both partitions but has not committed.
      const first = db.transaction().execute(async (trx) => {
        const created = await ensureObservationPartitions(trx, '2026-12-14');
        inside();
        await held;
        return created;
      });
      await firstIsInside;
      const second = ensureObservationPartitions(db, '2026-12-14');
      // Barrier: the second caller is queued on the lock, so its existence check cannot have run yet.
      const deadline = Date.now() + 10_000;
      while ((await lockWaiters()) === 0) {
        if (Date.now() > deadline) throw new Error('the second caller never waited for the lock');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      release();

      expect(await first).toEqual(['observation_2026_12', 'observation_2027_01']);
      expect(await second).toEqual([]);
      expect(await partitions()).toHaveLength(2);
    });
  });
});
