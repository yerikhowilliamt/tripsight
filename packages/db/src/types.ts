import type { Generated, GeneratedAlways } from 'kysely';

// The row types of ERD v1.1 §2, written by hand. Their values are what the pg driver returns:
// `date` as 'YYYY-MM-DD' text (see database.ts), `bigint` as text, `timestamptz` as Date. A geometry is
// written as EWKT ('SRID=4326;POINT(lng lat)') and read as hex EWKB.

export type UnmappedKind = 'trip' | 'stop';
export type DqTarget = 'archive_stop' | 'observation' | 'both';
export type RunKind = 'archive_services' | 'archive_disruptions' | 'stations' | 'gtfs_static';
export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface StationTable {
  station_code: string;
  uic_code: string | null;
  name_short: string;
  name_medium: string;
  name_long: string;
  country: string;
  station_type: string;
  location: string;
}

export interface OperatorTable {
  operator_code: string;
  name: string;
  gtfs_agency_id: string | null;
}

export interface GtfsTripTable {
  gtfs_trip_id: string;
  train_number: number | null;
  gtfs_agency_id: string;
  feed_date: string;
}

export interface GtfsStopTable {
  gtfs_stop_id: string;
  station_code: string | null;
  feed_date: string;
}

export interface ObservationTable {
  operating_day: string;
  train_number: number;
  station_code: string;
  operator_code: string | null;
  gtfs_trip_id: string;
  arrival_planned: Date | null;
  arrival_delay_s: number | null;
  departure_planned: Date | null;
  departure_delay_s: number | null;
  stop_cancelled: boolean;
  trip_cancelled: boolean;
  feed_timestamp: Date;
  first_seen_at: Date;
  last_seen_at: Date;
  quality_flags: string[] | null;
}

export interface LiveUnmappedTable {
  operating_day: string;
  kind: UnmappedKind;
  gtfs_id: string;
  occurrences: number;
  first_seen_at: Date;
  last_seen_at: Date;
}

export interface DataQualityRuleTable {
  rule_id: string;
  applies_to: DqTarget;
  description: string;
}

export interface IngestionRunTable {
  run_id: GeneratedAlways<string>;
  kind: RunKind;
  source_url: string;
  source_version: string;
  period_start: string | null;
  period_end: string | null;
  status: RunStatus;
  total_chunks: number | null;
  error: string | null;
  created_at: Generated<Date>;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface IngestionRunChunkTable {
  run_id: string;
  chunk_index: number;
  row_count: number;
  inserted_count: number;
  committed_at: Date;
}

export interface Database {
  station: StationTable;
  operator: OperatorTable;
  gtfs_trip: GtfsTripTable;
  gtfs_stop: GtfsStopTable;
  observation: ObservationTable;
  live_unmapped: LiveUnmappedTable;
  data_quality_rule: DataQualityRuleTable;
  ingestion_run: IngestionRunTable;
  ingestion_run_chunk: IngestionRunChunkTable;
}
