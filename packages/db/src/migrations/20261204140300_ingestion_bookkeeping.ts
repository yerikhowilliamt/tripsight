import { sql, type Kysely } from 'kysely';

// ERD v1.1 §2, Ingestion bookkeeping, and the correctness guarantees of ERD §5.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TYPE run_kind AS ENUM ('archive_services', 'archive_disruptions', 'stations', 'gtfs_static')
  `.execute(db);
  await sql`CREATE TYPE run_status AS ENUM ('queued', 'running', 'succeeded', 'failed')`.execute(db);

  await sql`
    CREATE TABLE ingestion_run (
      run_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      kind run_kind NOT NULL,
      source_url text NOT NULL,
      source_version text NOT NULL,
      period_start date,
      period_end date,
      status run_status NOT NULL,
      total_chunks integer,
      error text,
      created_at timestamptz NOT NULL DEFAULT now(),
      started_at timestamptz,
      finished_at timestamptz
    )
  `.execute(db);
  // One active or finished run per source version. A failed run is left out, so that it can be retried and
  // the retry resumes its chunks.
  await sql`
    CREATE UNIQUE INDEX ingestion_run_kind_source_url_source_version_idx
      ON ingestion_run (kind, source_url, source_version)
      WHERE status IN ('queued', 'running', 'succeeded')
  `.execute(db);

  // A chunk row is written in the chunk's own data transaction, so the primary key is what makes a resumed
  // run skip the chunks that already committed (System Design §5.1).
  await sql`
    CREATE TABLE ingestion_run_chunk (
      run_id bigint REFERENCES ingestion_run ON DELETE CASCADE,
      chunk_index integer,
      row_count integer NOT NULL,
      inserted_count integer NOT NULL,
      committed_at timestamptz NOT NULL,
      PRIMARY KEY (run_id, chunk_index)
    )
  `.execute(db);
}
