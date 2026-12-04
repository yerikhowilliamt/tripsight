import { sql, type Kysely } from 'kysely';

// ERD v1.1 §2, Live capture.
export async function up(db: Kysely<unknown>): Promise<void> {
  // Partitioned by month on operating_day, so the key must be part of the primary key (ERD §1). No partition
  // is created here and there is no default partition: a row outside every partition must fail (ERD §5).
  await sql`
    CREATE TABLE observation (
      operating_day date,
      train_number integer,
      station_code text,
      operator_code text,
      gtfs_trip_id text NOT NULL,
      arrival_planned timestamptz,
      arrival_delay_s integer,
      departure_planned timestamptz,
      departure_delay_s integer,
      stop_cancelled boolean NOT NULL,
      trip_cancelled boolean NOT NULL,
      feed_timestamp timestamptz NOT NULL,
      first_seen_at timestamptz NOT NULL,
      last_seen_at timestamptz NOT NULL,
      quality_flags text[],
      PRIMARY KEY (operating_day, train_number, station_code)
    ) PARTITION BY RANGE (operating_day)
  `.execute(db);
  // The live map's current-day lookup per station (ERD §5).
  await sql`
    CREATE INDEX observation_operating_day_station_code_idx ON observation (operating_day, station_code)
  `.execute(db);

  await sql`CREATE TYPE unmapped_kind AS ENUM ('trip', 'stop')`.execute(db);
  await sql`
    CREATE TABLE live_unmapped (
      operating_day date,
      kind unmapped_kind,
      gtfs_id text,
      occurrences integer NOT NULL,
      first_seen_at timestamptz NOT NULL,
      last_seen_at timestamptz NOT NULL,
      PRIMARY KEY (operating_day, kind, gtfs_id)
    )
  `.execute(db);
}
