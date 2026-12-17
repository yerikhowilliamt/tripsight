import { sql, type Kysely } from 'kysely';
import { createDatabase, ensureObservationPartitions, type Database } from '@tripsight/db';
import { startPostgis, type PostgisContainer } from '@tripsight/db/src/testing/postgis-container';
import { DQ, qualityFlags, type DelayUnit } from './rules';

interface Row {
  arrivalDelay?: number | null;
  departureDelay?: number | null;
  arrivalPlanned?: string | null;
  departurePlanned?: string | null;
  operatingDay?: string;
  stationCode?: string;
}

describe('data-quality rules on PostgreSQL', () => {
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
    await sql`INSERT INTO station (station_code, name_short, name_medium, name_long, country, station_type, location)
      VALUES ('UT', 'Utrecht C', 'Utrecht Centraal', 'Utrecht Centraal', 'NL', 'knooppuntIntercitystation',
        ST_SetSRID(ST_MakePoint(5.11, 52.09), 4326))`.execute(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  // Evaluates the flags expression over one row of typed literals; a column the test leaves out is NULL or clean.
  async function flagsOf(row: Row, unit: DelayUnit = 'minutes', executor: Kysely<Database> = db): Promise<string[] | null> {
    const r = {
      arrivalDelay: null,
      departureDelay: null,
      arrivalPlanned: null,
      departurePlanned: null,
      operatingDay: '2026-12-14',
      stationCode: 'UT',
      ...row,
    };
    const { rows } = await sql<{ flags: string[] | null }>`
      SELECT ${qualityFlags(
        {
          arrivalDelay: sql.ref('t.arrival_delay'),
          departureDelay: sql.ref('t.departure_delay'),
          arrivalPlanned: sql.ref('t.arrival_planned'),
          departurePlanned: sql.ref('t.departure_planned'),
          operatingDay: sql.ref('t.operating_day'),
          stationCode: sql.ref('t.station_code'),
        },
        unit,
      )} AS flags
      FROM (SELECT ${r.arrivalDelay}::integer AS arrival_delay, ${r.departureDelay}::integer AS departure_delay,
        ${r.arrivalPlanned}::timestamptz AS arrival_planned, ${r.departurePlanned}::timestamptz AS departure_planned,
        ${r.operatingDay}::date AS operating_day, ${r.stationCode}::text AS station_code) AS t`.execute(executor);
    return rows[0]?.flags ?? null;
  }

  const delayCases: [DelayUnit, number][] = [
    ['minutes', 1],
    ['seconds', 60],
  ];

  describe.each(delayCases)('delay in %s', (unit, k) => {
    it.each(['arrivalDelay', 'departureDelay'] as const)('DQ-001 flags %s at 1440 minutes, not one unit below', async (col) => {
      expect(await flagsOf({ [col]: 1440 * k }, unit)).toEqual(['DQ-001']);
      expect(await flagsOf({ [col]: 1440 * k - 1 }, unit)).toBeNull();
    });

    it.each(['arrivalDelay', 'departureDelay'] as const)('DQ-002 flags %s below -60 minutes, not at it', async (col) => {
      expect(await flagsOf({ [col]: -60 * k - 1 }, unit)).toEqual(['DQ-002']);
      expect(await flagsOf({ [col]: -60 * k }, unit)).toBeNull();
    });
  });

  // The bounds are written as UTC instants: the day is 23 or 25 hours long, so a fixed offset would be wrong.
  const dayCases: [string, string, string, string][] = [
    ['2027-03-28 (23 hours)', '2027-03-28', '2027-03-27T23:00:00Z', '2027-03-29T05:00:00Z'],
    ['2026-10-25 (25 hours)', '2026-10-25', '2026-10-24T22:00:00Z', '2026-10-26T04:00:00Z'],
    ['2026-12-14 (24 hours)', '2026-12-14', '2026-12-13T23:00:00Z', '2026-12-15T05:00:00Z'],
  ];

  describe.each(dayCases)('DQ-004 on %s', (_label, day, start, end) => {
    it.each(['arrivalPlanned', 'departurePlanned'] as const)('flags %s outside start .. start + 30 h only', async (col) => {
      const shift = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000).toISOString();
      const at = (iso: string) => flagsOf({ operatingDay: day, [col]: iso });
      expect(await at(start)).toBeNull();
      expect(await at(end)).toBeNull();
      expect(await at(shift(start, -1))).toEqual(['DQ-004']);
      expect(await at(shift(end, 1))).toEqual(['DQ-004']);
    });
  });

  it('DQ-004 does not flag a service that crosses midnight', async () => {
    // 00:30 local on the 15th, a trip of operating day the 14th.
    expect(await flagsOf({ operatingDay: '2026-12-14', departurePlanned: '2026-12-14T23:30:00Z' })).toBeNull();
  });

  it('DQ-003 flags a code missing from station, matching the code exactly', async () => {
    expect(await flagsOf({ stationCode: 'UT' })).toBeNull();
    expect(await flagsOf({ stationCode: 'XX' })).toEqual(['DQ-003']);
    expect(await flagsOf({ stationCode: 'ut' })).toEqual(['DQ-003']);
  });

  it('DQ-003 flags an unknown code when the caller passes the column without a table name', async () => {
    // Inside the subquery over station, a bare station_code would bind to station's own column.
    const flags = async (code: string) => {
      const { rows } = await sql<{ flags: string[] | null }>`
        SELECT ${qualityFlags(
          {
            arrivalDelay: sql`NULL::integer`,
            departureDelay: sql`NULL::integer`,
            arrivalPlanned: sql`NULL::timestamptz`,
            departurePlanned: sql`NULL::timestamptz`,
            operatingDay: sql`'2026-12-14'::date`,
            stationCode: sql.ref('station_code'),
          },
          'minutes',
        )} AS flags FROM (SELECT ${code}::text AS station_code) AS t`.execute(db);
      return rows[0]?.flags ?? null;
    };
    expect(await flags('XX')).toEqual(['DQ-003']);
    expect(await flags('UT')).toBeNull();
  });

  it('DQ-004 bounds do not depend on the session time zone', async () => {
    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL TIME ZONE 'Pacific/Auckland'`.execute(trx);
      for (const [, day, start, end] of dayCases) {
        const at = (iso: string) => flagsOf({ operatingDay: day, departurePlanned: iso }, 'minutes', trx);
        const shift = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000).toISOString();
        expect(await at(start)).toBeNull();
        expect(await at(end)).toBeNull();
        expect(await at(shift(start, -1))).toEqual(['DQ-004']);
        expect(await at(shift(end, 1))).toEqual(['DQ-004']);
      }
    });
  });

  it('combines flags in rule order and gives NULL for a clean row and for NULL inputs', async () => {
    expect(await flagsOf({ arrivalDelay: 1440, stationCode: 'XX' })).toEqual(['DQ-001', 'DQ-003']);
    expect(await flagsOf({ departureDelay: -61, departurePlanned: '2026-12-13T22:59:59Z' })).toEqual(['DQ-002', 'DQ-004']);
    expect(await flagsOf({ arrivalDelay: 5, departureDelay: 0 })).toBeNull();
    expect(await flagsOf({})).toBeNull();
  });

  it('every rule ID exists in data_quality_rule', async () => {
    const { rows } = await sql<{ rule_id: string }>`SELECT rule_id FROM data_quality_rule`.execute(db);
    const seeded = rows.map((row) => row.rule_id);
    for (const id of Object.values(DQ)) expect(seeded).toContain(id);
  });

  it('stores the flags array in observation.quality_flags from an INSERT ... SELECT', async () => {
    await ensureObservationPartitions(db, '2026-12-14');
    await sql`
      INSERT INTO observation (operating_day, train_number, station_code, gtfs_trip_id, stop_cancelled, trip_cancelled,
        feed_timestamp, first_seen_at, last_seen_at, arrival_delay_s, quality_flags)
      SELECT t.operating_day, 3512, t.station_code, 'trip-1', false, false, now(), now(), now(), t.arrival_delay_s,
        ${qualityFlags(
          {
            arrivalDelay: sql.ref('t.arrival_delay_s'),
            departureDelay: sql`NULL::integer`,
            arrivalPlanned: sql`NULL::timestamptz`,
            departurePlanned: sql`NULL::timestamptz`,
            operatingDay: sql.ref('t.operating_day'),
            stationCode: sql.ref('t.station_code'),
          },
          'seconds',
        )}
      FROM (SELECT '2026-12-14'::date AS operating_day, 'XX'::text AS station_code, 86400 AS arrival_delay_s) AS t`.execute(db);
    const row = await db.selectFrom('observation').select('quality_flags').executeTakeFirstOrThrow();
    expect(row.quality_flags).toEqual(['DQ-001', 'DQ-003']);
  });
});
