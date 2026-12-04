import { sql, type Kysely, type RawBuilder } from 'kysely';
import { createDatabase } from './database';
import { migrateToLatest } from './migrate';
import { startPostgis, type PostgisContainer } from './testing/postgis-container';
import type { Database } from './types';

// Objects that belong to an extension (PostGIS's spatial_ref_sys, its functions and types) are the
// extension's, not ours: they are left out so that the lists below hold only what migrations create.
function notInExtension(catalog: 'pg_class' | 'pg_type' | 'pg_proc', oid: string): RawBuilder<unknown> {
  return sql`NOT EXISTS (SELECT 1 FROM pg_depend d
    WHERE d.classid = ${catalog}::regclass AND d.objid = ${sql.ref(oid)} AND d.deptype = 'e')`;
}

const OUR_TABLES = sql`SELECT t.oid FROM pg_class t
  WHERE t.relnamespace = 'public'::regnamespace AND t.relkind IN ('r', 'p') AND ${notInExtension('pg_class', 't.oid')}`;
// Kysely's bookkeeping tables are approved as Kysely creates them: only their names and indexes are pinned.
const ERD_TABLES = sql`${OUR_TABLES} AND t.relname NOT LIKE 'kysely\\_%'`;

/** The first column of every row, in the order the query gives. */
async function column(db: Kysely<Database>, query: RawBuilder<Record<string, unknown>>): Promise<unknown[]> {
  return (await query.execute(db)).rows.map((row) => Object.values(row)[0]);
}

interface Column {
  table: string;
  column: string;
  type: string;
  not_null: boolean;
  default_value: string | null;
  identity: string;
}

function describeColumn(c: Column): string {
  const notNull = c.not_null ? ' NOT NULL' : '';
  const defaultValue = c.default_value === null ? '' : ` DEFAULT ${c.default_value}`;
  const identity = c.identity === 'a' ? ' GENERATED ALWAYS AS IDENTITY' : '';
  return `${c.table}.${c.column} ${c.type}${notNull}${defaultValue}${identity}`;
}

// Every kind of schema object a migration can create, as plain lists, sorted byte-wise so that the order
// never depends on a collation. Any object the ERD does not state makes the comparison below fail.
async function catalog(db: Kysely<Database>) {
  return {
    databases: await column(db, sql`SELECT datname FROM pg_database ORDER BY datname COLLATE "C"`),
    schemas: await column(
      db,
      sql`SELECT nspname FROM pg_namespace
        WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' ORDER BY nspname COLLATE "C"`,
    ),
    extensions: await column(db, sql`SELECT extname FROM pg_extension ORDER BY extname COLLATE "C"`),
    searchPath: (await column(db, sql`SHOW search_path`))[0],
    relations: await column(
      db,
      sql`SELECT c.relname || ' ' || c.relkind::text FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind NOT IN ('i', 'I')
          AND ${notInExtension('pg_class', 'c.oid')}
          -- A composite type of an extension (PostGIS's geometry_dump) is recorded through its pg_type row.
          AND ${notInExtension('pg_type', 'c.reltype')}
        ORDER BY c.relname COLLATE "C"`,
    ),
    partitionKeys: await column(
      db,
      sql`SELECT c.relname || ' ' || pg_get_partkeydef(c.oid) FROM pg_class c
        WHERE c.oid IN (${OUR_TABLES}) AND c.relkind = 'p' ORDER BY c.relname COLLATE "C"`,
    ),
    indexes: await column(
      db,
      sql`SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i
        WHERE i.indrelid IN (${OUR_TABLES}) ORDER BY i.indexrelid::regclass::text COLLATE "C"`,
    ),
    columns: (
      await sql<Column>`SELECT c.relname AS table, a.attname AS column, format_type(a.atttypid, a.atttypmod) AS type,
          a.attnotnull AS not_null, pg_get_expr(d.adbin, d.adrelid) AS default_value, a.attidentity::text AS identity
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE c.oid IN (${ERD_TABLES}) AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY c.relname COLLATE "C", a.attnum`.execute(db)
    ).rows.map(describeColumn),
    constraints: await column(
      db,
      sql`SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint
        WHERE conrelid IN (${ERD_TABLES}) ORDER BY conrelid::regclass::text COLLATE "C", conname COLLATE "C"`,
    ),
    types: (
      await sql<{ typname: string; typtype: string; labels: string[] }>`SELECT t.typname, t.typtype::text AS typtype,
          array(SELECT e.enumlabel::text FROM pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder) AS labels
        FROM pg_type t
        WHERE t.typnamespace = 'public'::regnamespace AND t.typrelid = 0 AND t.typcategory <> 'A'
          AND ${notInExtension('pg_type', 't.oid')}
        ORDER BY t.typname COLLATE "C"`.execute(db)
    ).rows,
    functions: await column(
      db,
      sql`SELECT p.proname FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND ${notInExtension('pg_proc', 'p.oid')}`,
    ),
    triggers: await column(
      db,
      sql`SELECT g.tgname FROM pg_trigger g WHERE g.tgrelid IN (${OUR_TABLES}) AND NOT g.tgisinternal`,
    ),
    // A view's own rule is _RETURN, and views are listed under relations.
    rules: await column(
      db,
      sql`SELECT r.rulename FROM pg_rewrite r WHERE r.ev_class IN (${OUR_TABLES}) AND r.rulename <> '_RETURN'`,
    ),
    rowSecurity: await column(
      db,
      sql`SELECT c.relname FROM pg_class c
        WHERE c.oid IN (${OUR_TABLES}) AND (c.relrowsecurity OR c.relforcerowsecurity)`,
    ),
    policies: await column(db, sql`SELECT p.polname FROM pg_policy p WHERE p.polrelid IN (${OUR_TABLES})`),
    unlogged: await column(
      db,
      sql`SELECT c.relname FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relpersistence <> 'p'
          AND ${notInExtension('pg_class', 'c.oid')}`,
    ),
    statistics: await column(
      db,
      sql`SELECT s.stxname FROM pg_statistic_ext s WHERE s.stxnamespace = 'public'::regnamespace`,
    ),
    collations: await column(
      db,
      sql`SELECT c.relname || '.' || a.attname FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_type t ON t.oid = a.atttypid
        WHERE c.oid IN (${ERD_TABLES}) AND a.attnum > 0 AND NOT a.attisdropped AND a.attcollation <> t.typcollation`,
    ),
  };
}

// Kinds of object that no migration of ERD v1.1 creates, before or after the migrations.
const ABSENT = {
  functions: [],
  triggers: [],
  rules: [],
  rowSecurity: [],
  policies: [],
  unlogged: [],
  statistics: [],
  collations: [],
};

describe('database schema', () => {
  let postgis: PostgisContainer;

  beforeAll(async () => {
    postgis = await startPostgis();
  }, 180_000);

  afterAll(async () => {
    await postgis.stop();
  });

  it("the container's own database, set up like the Compose one, holds only what the migrations create", async () => {
    const db = createDatabase(postgis.ownDatabaseUrl);
    const ownName = new URL(postgis.ownDatabaseUrl).pathname.slice(1);
    try {
      const before = await catalog(db);
      await migrateToLatest(db);
      const after = await catalog(db);

      const untouched = {
        databases: ['postgres', 'template0', 'template1', ownName].sort(),
        schemas: ['public'],
        searchPath: '"$user", public',
      };
      expect(before).toEqual({
        ...untouched,
        ...ABSENT,
        extensions: ['plpgsql'],
        relations: [],
        partitionKeys: [],
        indexes: [],
        columns: [],
        constraints: [],
        types: [],
      });
      // ERD v1.1 §2 (entities, columns) and §5 (keys, constraints, indexes). None of the archive, disruption,
      // reconciliation or rollup tables, which later migrations add.
      expect(after).toEqual({
        ...untouched,
        ...ABSENT,
        extensions: ['plpgsql', 'postgis'],
        relations: [
          'data_quality_rule r',
          'gtfs_stop r',
          'gtfs_trip r',
          'ingestion_run r',
          'ingestion_run_chunk r',
          'ingestion_run_run_id_seq S',
          'kysely_migration r',
          'kysely_migration_lock r',
          'live_unmapped r',
          'observation p',
          'operator r',
          'station r',
        ],
        partitionKeys: ['observation RANGE (operating_day)'],
        indexes: [
          'CREATE UNIQUE INDEX data_quality_rule_pkey ON public.data_quality_rule USING btree (rule_id)',
          'CREATE UNIQUE INDEX gtfs_stop_pkey ON public.gtfs_stop USING btree (gtfs_stop_id)',
          'CREATE UNIQUE INDEX gtfs_trip_pkey ON public.gtfs_trip USING btree (gtfs_trip_id)',
          'CREATE UNIQUE INDEX ingestion_run_chunk_pkey ON public.ingestion_run_chunk USING btree (run_id, chunk_index)',
          "CREATE UNIQUE INDEX ingestion_run_kind_source_url_source_version_idx ON public.ingestion_run USING btree (kind, source_url, source_version) WHERE (status = ANY (ARRAY['queued'::run_status, 'running'::run_status, 'succeeded'::run_status]))",
          'CREATE UNIQUE INDEX ingestion_run_pkey ON public.ingestion_run USING btree (run_id)',
          'CREATE UNIQUE INDEX kysely_migration_lock_pkey ON public.kysely_migration_lock USING btree (id)',
          'CREATE UNIQUE INDEX kysely_migration_pkey ON public.kysely_migration USING btree (name)',
          'CREATE UNIQUE INDEX live_unmapped_pkey ON public.live_unmapped USING btree (operating_day, kind, gtfs_id)',
          'CREATE INDEX observation_operating_day_station_code_idx ON ONLY public.observation USING btree (operating_day, station_code)',
          'CREATE UNIQUE INDEX observation_pkey ON ONLY public.observation USING btree (operating_day, train_number, station_code)',
          'CREATE UNIQUE INDEX operator_gtfs_agency_id_key ON public.operator USING btree (gtfs_agency_id)',
          'CREATE UNIQUE INDEX operator_pkey ON public.operator USING btree (operator_code)',
          'CREATE INDEX station_location_idx ON public.station USING gist (location)',
          'CREATE UNIQUE INDEX station_pkey ON public.station USING btree (station_code)',
          'CREATE UNIQUE INDEX station_uic_code_key ON public.station USING btree (uic_code)',
        ],
        columns: [
          'data_quality_rule.rule_id text NOT NULL',
          'data_quality_rule.applies_to dq_target NOT NULL',
          'data_quality_rule.description text NOT NULL',
          'gtfs_stop.gtfs_stop_id text NOT NULL',
          'gtfs_stop.station_code text',
          'gtfs_stop.feed_date date NOT NULL',
          'gtfs_trip.gtfs_trip_id text NOT NULL',
          'gtfs_trip.train_number integer',
          'gtfs_trip.gtfs_agency_id text NOT NULL',
          'gtfs_trip.feed_date date NOT NULL',
          'ingestion_run.run_id bigint NOT NULL GENERATED ALWAYS AS IDENTITY',
          'ingestion_run.kind run_kind NOT NULL',
          'ingestion_run.source_url text NOT NULL',
          'ingestion_run.source_version text NOT NULL',
          'ingestion_run.period_start date',
          'ingestion_run.period_end date',
          'ingestion_run.status run_status NOT NULL',
          'ingestion_run.total_chunks integer',
          'ingestion_run.error text',
          'ingestion_run.created_at timestamp with time zone NOT NULL DEFAULT now()',
          'ingestion_run.started_at timestamp with time zone',
          'ingestion_run.finished_at timestamp with time zone',
          'ingestion_run_chunk.run_id bigint NOT NULL',
          'ingestion_run_chunk.chunk_index integer NOT NULL',
          'ingestion_run_chunk.row_count integer NOT NULL',
          'ingestion_run_chunk.inserted_count integer NOT NULL',
          'ingestion_run_chunk.committed_at timestamp with time zone NOT NULL',
          'live_unmapped.operating_day date NOT NULL',
          'live_unmapped.kind unmapped_kind NOT NULL',
          'live_unmapped.gtfs_id text NOT NULL',
          'live_unmapped.occurrences integer NOT NULL',
          'live_unmapped.first_seen_at timestamp with time zone NOT NULL',
          'live_unmapped.last_seen_at timestamp with time zone NOT NULL',
          'observation.operating_day date NOT NULL',
          'observation.train_number integer NOT NULL',
          'observation.station_code text NOT NULL',
          'observation.operator_code text',
          'observation.gtfs_trip_id text NOT NULL',
          'observation.arrival_planned timestamp with time zone',
          'observation.arrival_delay_s integer',
          'observation.departure_planned timestamp with time zone',
          'observation.departure_delay_s integer',
          'observation.stop_cancelled boolean NOT NULL',
          'observation.trip_cancelled boolean NOT NULL',
          'observation.feed_timestamp timestamp with time zone NOT NULL',
          'observation.first_seen_at timestamp with time zone NOT NULL',
          'observation.last_seen_at timestamp with time zone NOT NULL',
          'observation.quality_flags text[]',
          'operator.operator_code text NOT NULL',
          'operator.name text NOT NULL',
          'operator.gtfs_agency_id text',
          'station.station_code text NOT NULL',
          'station.uic_code text',
          'station.name_short text NOT NULL',
          'station.name_medium text NOT NULL',
          'station.name_long text NOT NULL',
          'station.country character(2) NOT NULL',
          'station.station_type text NOT NULL',
          'station.location geometry(Point,4326) NOT NULL',
        ],
        constraints: [
          'data_quality_rule data_quality_rule_pkey PRIMARY KEY (rule_id)',
          'gtfs_stop gtfs_stop_pkey PRIMARY KEY (gtfs_stop_id)',
          'gtfs_trip gtfs_trip_pkey PRIMARY KEY (gtfs_trip_id)',
          'ingestion_run ingestion_run_pkey PRIMARY KEY (run_id)',
          'ingestion_run_chunk ingestion_run_chunk_pkey PRIMARY KEY (run_id, chunk_index)',
          'ingestion_run_chunk ingestion_run_chunk_run_id_fkey FOREIGN KEY (run_id) REFERENCES ingestion_run(run_id) ON DELETE CASCADE',
          'live_unmapped live_unmapped_pkey PRIMARY KEY (operating_day, kind, gtfs_id)',
          'observation observation_pkey PRIMARY KEY (operating_day, train_number, station_code)',
          'operator operator_gtfs_agency_id_key UNIQUE (gtfs_agency_id)',
          'operator operator_pkey PRIMARY KEY (operator_code)',
          'station station_pkey PRIMARY KEY (station_code)',
          'station station_uic_code_key UNIQUE (uic_code)',
        ],
        types: [
          { typname: 'dq_target', typtype: 'e', labels: ['archive_stop', 'observation', 'both'] },
          { typname: 'run_kind', typtype: 'e', labels: ['archive_services', 'archive_disruptions', 'stations', 'gtfs_static'] },
          { typname: 'run_status', typtype: 'e', labels: ['queued', 'running', 'succeeded', 'failed'] },
          { typname: 'unmapped_kind', typtype: 'e', labels: ['trip', 'stop'] },
        ],
      });
    } finally {
      await db.destroy();
    }
  });

  it('returns a date and an array of dates as text, whatever the time zone of this process', async () => {
    const db = createDatabase(await postgis.createDatabase({ migrate: false }));
    try {
      const { rows } = await sql<{ day: string; days: (string | null)[] }>`
        SELECT DATE '2026-03-29' AS day, ARRAY[DATE '2026-03-29', NULL] AS days`.execute(db);

      expect(rows).toEqual([{ day: '2026-03-29', days: ['2026-03-29', null] }]);
    } finally {
      await db.destroy();
    }
  });

  it('reports an idle connection the server closes, and keeps working', async () => {
    const url = await postgis.createDatabase({ migrate: false });
    let reported: (error: Error) => void = () => undefined;
    const closed = new Promise<Error>((resolve) => (reported = resolve));
    const db = createDatabase(url, (error) => {
      reported(error);
    });
    const admin = createDatabase(url);
    try {
      await sql`SELECT 1`.execute(db);
      // The pool now holds one idle client; ending its backend is what a server restart does to it.
      await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()`.execute(admin);

      expect((await closed).message).toMatch(/terminat/);
      const { rows } = await sql<{ one: number }>`SELECT 1 AS one`.execute(db);
      expect(rows).toEqual([{ one: 1 }]);
    } finally {
      await Promise.all([db.destroy(), admin.destroy()]);
    }
  });

  it('stores and reads back a full row of every table through the Database types', async () => {
    const db = createDatabase(await postgis.createDatabase());
    try {
      await sql`CREATE TABLE observation_2026_12 PARTITION OF observation
        FOR VALUES FROM ('2026-12-01') TO ('2027-01-01')`.execute(db);
      const at = new Date('2026-12-01T08:00:00.000Z');

      const station = {
        station_code: 'UT',
        uic_code: '8400621',
        name_short: 'Utrecht',
        name_medium: 'Utrecht C.',
        name_long: 'Utrecht Centraal',
        country: 'NL',
        station_type: 'megastation',
        location: 'SRID=4326;POINT(5.110278 52.088889)',
      };
      const operator = { operator_code: 'NS', name: 'Nederlandse Spoorwegen', gtfs_agency_id: 'NS' };
      const gtfsTrip = { gtfs_trip_id: 'trip-1', train_number: 3512, gtfs_agency_id: 'NS', feed_date: '2026-12-01' };
      const gtfsStop = { gtfs_stop_id: 'stop-1', station_code: 'UT', feed_date: '2026-12-01' };
      const observation = {
        operating_day: '2026-12-01',
        train_number: 3512,
        station_code: 'UT',
        operator_code: 'NS',
        gtfs_trip_id: 'trip-1',
        arrival_planned: at,
        arrival_delay_s: 120,
        departure_planned: at,
        departure_delay_s: 180,
        stop_cancelled: false,
        trip_cancelled: false,
        feed_timestamp: at,
        first_seen_at: at,
        last_seen_at: at,
        quality_flags: ['DQ-003'],
      };
      const unmapped = {
        operating_day: '2026-12-01',
        kind: 'stop' as const,
        gtfs_id: 'stop-9',
        occurrences: 3,
        first_seen_at: at,
        last_seen_at: at,
      };
      const run = {
        kind: 'gtfs_static' as const,
        source_url: 'https://example.invalid/gtfs-nl.zip',
        source_version: '"etag-1"',
        period_start: '2026-12-01',
        period_end: '2026-12-31',
        status: 'succeeded' as const,
        total_chunks: 1,
        error: null,
        started_at: at,
        finished_at: at,
      };

      await db.insertInto('station').values(station).execute();
      await db.insertInto('operator').values(operator).execute();
      await db.insertInto('gtfs_trip').values(gtfsTrip).execute();
      await db.insertInto('gtfs_stop').values(gtfsStop).execute();
      await db.insertInto('observation').values(observation).execute();
      await db.insertInto('live_unmapped').values(unmapped).execute();
      const { run_id } = await db.insertInto('ingestion_run').values(run).returning('run_id').executeTakeFirstOrThrow();
      const chunk = { run_id, chunk_index: 0, row_count: 10, inserted_count: 8, committed_at: at };
      await db.insertInto('ingestion_run_chunk').values(chunk).execute();

      const storedStation = await db.selectFrom('station').selectAll().executeTakeFirstOrThrow();
      const point = await sql<{ wkt: string }>`SELECT ST_AsEWKT(location) AS wkt FROM station`.execute(db);
      expect({ ...storedStation, location: point.rows[0]?.wkt }).toEqual(station);
      expect(await db.selectFrom('operator').selectAll().execute()).toEqual([operator]);
      expect(await db.selectFrom('gtfs_trip').selectAll().execute()).toEqual([gtfsTrip]);
      expect(await db.selectFrom('gtfs_stop').selectAll().execute()).toEqual([gtfsStop]);
      // A date comes back as the same calendar day, whatever the time zone of this process.
      expect(await db.selectFrom('observation').selectAll().execute()).toEqual([observation]);
      expect(await db.selectFrom('live_unmapped').selectAll().execute()).toEqual([unmapped]);
      expect(await db.selectFrom('ingestion_run').selectAll().execute()).toEqual([
        { ...run, run_id, created_at: expect.any(Date) as Date },
      ]);
      expect(await db.selectFrom('ingestion_run_chunk').selectAll().execute()).toEqual([chunk]);
    } finally {
      await db.destroy();
    }
  });
});
