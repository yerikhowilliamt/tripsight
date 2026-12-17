import { sql, type RawBuilder } from 'kysely';

// The IDs and conditions are ERD §2, Data quality (seeded by a migration). A new rule is a new migration.
export const DQ = {
  delayTooLong: 'DQ-001',
  delayTooEarly: 'DQ-002',
  unknownStation: 'DQ-003',
  plannedOutsideDay: 'DQ-004',
} as const;

// The initial thresholds of ERD §2; changing one needs the project owner's approval.
export const THRESHOLDS = { delayAtLeastMinutes: 1440, delayBelowMinutes: -60, plannedWithinHours: 30 } as const;

export type DelayUnit = 'seconds' | 'minutes';

/** The archive gives minutes and the live feed seconds (ERD §1): each rule compares in the column's own unit. */
export function delayThresholds(unit: DelayUnit): { atLeast: number; below: number } {
  const perMinute = unit === 'seconds' ? 60 : 1;
  return { atLeast: THRESHOLDS.delayAtLeastMinutes * perMinute, below: THRESHOLDS.delayBelowMinutes * perMinute };
}

/** SQL expressions for the columns of the statement that applies the rules (a table column, or a value of `unnest`). */
export interface RuleColumns {
  arrivalDelay: RawBuilder<unknown>;
  departureDelay: RawBuilder<unknown>;
  arrivalPlanned: RawBuilder<unknown>;
  departurePlanned: RawBuilder<unknown>;
  operatingDay: RawBuilder<unknown>;
  stationCode: RawBuilder<unknown>;
}

/** One boolean per rule; NULL (an absent delay or time) means the rule does not flag the row. */
export function ruleConditions(c: RuleColumns, unit: DelayUnit): Record<(typeof DQ)[keyof typeof DQ], RawBuilder<boolean>> {
  const { atLeast, below } = delayThresholds(unit);
  // Local midnight of the operating day, an instant that moves with the 23- and 25-hour days (ERD §1). Adding
  // hours to a timestamptz counts elapsed time, so the end of the window is 30 real hours later.
  const dayStart = sql`(${c.operatingDay}::timestamp AT TIME ZONE 'Europe/Amsterdam')`;
  const dayEnd = sql`(${dayStart} + ${THRESHOLDS.plannedWithinHours}::integer * interval '1 hour')`;
  const outside = (planned: RawBuilder<unknown>) => sql`(${planned} < ${dayStart} OR ${planned} > ${dayEnd})`;
  return {
    [DQ.delayTooLong]: sql<boolean>`(${c.arrivalDelay} >= ${atLeast}::integer OR ${c.departureDelay} >= ${atLeast}::integer)`,
    [DQ.delayTooEarly]: sql<boolean>`(${c.arrivalDelay} < ${below}::integer OR ${c.departureDelay} < ${below}::integer)`,
    // Compared as stored: the rule never corrects a code (FR-4).
    // NOT IN, not a correlated NOT EXISTS: a bare `station_code` from the caller would bind to station's own column there.
    [DQ.unknownStation]: sql<boolean>`${c.stationCode} NOT IN (SELECT station_code FROM station)`,
    [DQ.plannedOutsideDay]: sql<boolean>`(${outside(c.arrivalPlanned)} OR ${outside(c.departurePlanned)})`,
  };
}

/** The `quality_flags` value: the IDs of the rules the row breaks, in ID order, or NULL when it breaks none. */
export function qualityFlags(columns: RuleColumns, unit: DelayUnit): RawBuilder<string[] | null> {
  const parts = Object.entries(ruleConditions(columns, unit)).map(
    ([id, condition]) => sql`CASE WHEN ${condition} THEN ${id}::text END`,
  );
  return sql<string[] | null>`NULLIF(array_remove(ARRAY[${sql.join(parts)}]::text[], NULL), '{}')`;
}
