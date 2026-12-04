import { sql, type Insertable, type Kysely } from 'kysely';
import { createDatabase } from './database';
import { startPostgis, type PostgisContainer } from './testing/postgis-container';
import type { Database, StationTable } from './types';

const at = new Date('2026-12-15T08:00:00.000Z');

function station(overrides: Partial<Insertable<StationTable>> = {}): Insertable<StationTable> {
  return {
    station_code: 'UT',
    name_short: 'Utrecht',
    name_medium: 'Utrecht C.',
    name_long: 'Utrecht Centraal',
    country: 'NL',
    station_type: 'megastation',
    location: 'SRID=4326;POINT(5.110278 52.088889)',
    ...overrides,
  };
}

describe('constraints', () => {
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

  it('seeds the data-quality rules DQ-001 to DQ-004, each applying to both tables', async () => {
    const rules = await db
      .selectFrom('data_quality_rule')
      .select(['rule_id', 'applies_to', 'description'])
      .orderBy('rule_id')
      .execute();

    // The conditions of ERD v1.1 §2, Data quality: the thresholds in them are what each rule means.
    expect(rules).toEqual([
      {
        rule_id: 'DQ-001',
        applies_to: 'both',
        description: 'Arrival or departure delay ≥ 1440 minutes (the artefact of trains that cross midnight)',
      },
      { rule_id: 'DQ-002', applies_to: 'both', description: 'Arrival or departure delay < −60 minutes' },
      { rule_id: 'DQ-003', applies_to: 'both', description: 'station_code not present in station' },
      {
        rule_id: 'DQ-004',
        applies_to: 'both',
        description: 'Planned time more than 30 hours after the start of the operating day, or before it',
      },
    ]);
  });

  describe('station.location', () => {
    it('accepts a point in SRID 4326', async () => {
      await db.insertInto('station').values(station()).execute();
    });

    it.each([
      ['a line', 'SRID=4326;LINESTRING(5.11 52.09, 4.9 52.38)', /Geometry type \(LineString\) does not match column type \(Point\)/],
      ['a point in another SRID', 'SRID=28992;POINT(136000 456000)', /Geometry SRID \(28992\) does not match column SRID \(4326\)/],
    ])('rejects %s', async (_case, location, message) => {
      await expect(db.insertInto('station').values(station({ location })).execute()).rejects.toThrow(message);
    });

    // PostGIS gives a geometry with no SRID the column's SRID instead of rejecting it, so what is stored is
    // still a point in SRID 4326. A loader must not pass coordinates of another system without their SRID.
    it('stores a point given without an SRID as a point in SRID 4326', async () => {
      await db.insertInto('station').values(station({ location: 'POINT(5.11 52.09)' })).execute();

      const { rows } = await sql<{ wkt: string }>`SELECT ST_AsEWKT(location) AS wkt FROM station`.execute(db);

      expect(rows).toEqual([{ wkt: 'SRID=4326;POINT(5.11 52.09)' }]);
    });
  });

  // UNIQUE treats NULLs as distinct, so many rows may leave the code empty.
  it.each([
    [
      'station.uic_code',
      (code: string | null, key: string) =>
        db.insertInto('station').values(station({ station_code: key, uic_code: code })),
    ],
    [
      'operator.gtfs_agency_id',
      (code: string | null, key: string) =>
        db.insertInto('operator').values({ operator_code: key, name: key, gtfs_agency_id: code }),
    ],
  ])('%s is unique and may be NULL in several rows', async (_column, insert) => {
    await insert(null, 'A').execute();
    await insert(null, 'B').execute();
    await insert('X1', 'C').execute();

    await expect(insert('X1', 'D').execute()).rejects.toMatchObject({ code: '23505' });
  });

  // A valid row is stored, then one column at a time is set to NULL: the database must refuse each.
  describe('NOT NULL columns', () => {
    it.each([
      // The partition key is checked by routing first: a NULL day fits no partition (23514). Its NOT NULL is
      // shown by the catalog test.
      ['operating_day', '23514'],
      ['train_number', '23502'],
      ['station_code', '23502'],
      ['gtfs_trip_id', '23502'],
      ['stop_cancelled', '23502'],
      ['trip_cancelled', '23502'],
      ['feed_timestamp', '23502'],
      ['first_seen_at', '23502'],
      ['last_seen_at', '23502'],
    ])('observation.%s rejects NULL', async (column, code) => {
      await sql`CREATE TABLE observation_2026_12 PARTITION OF observation
        FOR VALUES FROM ('2026-12-01') TO ('2027-01-01')`.execute(db);
      await db
        .insertInto('observation')
        .values({
          operating_day: '2026-12-15',
          train_number: 3512,
          station_code: 'UT',
          gtfs_trip_id: 'trip-1',
          stop_cancelled: false,
          trip_cancelled: false,
          feed_timestamp: at,
          first_seen_at: at,
          last_seen_at: at,
        })
        .execute();

      await expect(sql`UPDATE observation SET ${sql.ref(column)} = NULL`.execute(db)).rejects.toMatchObject(
        code === '23502' ? { code, column } : { code },
      );
    });

    it.each(['kind', 'source_url', 'source_version', 'status', 'created_at'])(
      'ingestion_run.%s rejects NULL',
      async (column) => {
        await db
          .insertInto('ingestion_run')
          .values({
            kind: 'stations',
            source_url: 'https://example.invalid/stations.csv',
            source_version: '"etag-1"',
            status: 'queued',
          })
          .execute();

        await expect(sql`UPDATE ingestion_run SET ${sql.ref(column)} = NULL`.execute(db)).rejects.toMatchObject({
          code: '23502',
          column,
        });
      },
    );
  });
});
