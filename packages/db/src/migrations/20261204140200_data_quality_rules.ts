import { sql, type Kysely } from 'kysely';

// ERD v1.1 §2, Data quality. The rules are seeded here; a new rule is a new migration, and a rule's ID is
// never reused. The thresholds are initial until PRD OQ-4 is answered.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE TYPE dq_target AS ENUM ('archive_stop', 'observation', 'both')`.execute(db);
  await sql`
    CREATE TABLE data_quality_rule (
      rule_id text PRIMARY KEY,
      applies_to dq_target NOT NULL,
      description text NOT NULL
    )
  `.execute(db);
  await sql`
    INSERT INTO data_quality_rule (rule_id, applies_to, description) VALUES
      ('DQ-001', 'both', 'Arrival or departure delay ≥ 1440 minutes (the artefact of trains that cross midnight)'),
      ('DQ-002', 'both', 'Arrival or departure delay < −60 minutes'),
      ('DQ-003', 'both', 'station_code not present in station'),
      ('DQ-004', 'both', 'Planned time more than 30 hours after the start of the operating day, or before it')
  `.execute(db);
}
