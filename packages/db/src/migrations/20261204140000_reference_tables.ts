import { sql, type Kysely } from 'kysely';

// ERD v1.1 §2, Reference data. Codes that come from an external source are logical references without
// an FK (ERD §1, Conventions): a row with an unknown code must still be stored and flagged (FR-4).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE station (
      station_code text PRIMARY KEY,
      uic_code text UNIQUE,
      name_short text NOT NULL,
      name_medium text NOT NULL,
      name_long text NOT NULL,
      country char(2) NOT NULL,
      station_type text NOT NULL,
      location geometry(Point, 4326) NOT NULL
    )
  `.execute(db);
  // The live map's bounding-box query (ERD §5).
  await sql`CREATE INDEX station_location_idx ON station USING gist (location)`.execute(db);

  await sql`
    CREATE TABLE operator (
      operator_code text PRIMARY KEY,
      name text NOT NULL,
      gtfs_agency_id text UNIQUE
    )
  `.execute(db);

  await sql`
    CREATE TABLE gtfs_trip (
      gtfs_trip_id text PRIMARY KEY,
      train_number integer,
      gtfs_agency_id text NOT NULL,
      feed_date date NOT NULL
    )
  `.execute(db);

  await sql`
    CREATE TABLE gtfs_stop (
      gtfs_stop_id text PRIMARY KEY,
      station_code text,
      feed_date date NOT NULL
    )
  `.execute(db);
}
