import { sql, type Kysely } from 'kysely';
import type { Database } from './types';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// The key is only a name for the lock: it is not a schema object, so ERD §5 still lists every partition rule.
const LOCK_KEY = 'observation_partitions';

function firstOfMonth(year: number, month: number): string {
  // Month 12 + 1 rolls into January of the next year.
  const date = new Date(Date.UTC(year, month - 1, 1));
  return `${String(date.getUTCFullYear())}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function parseDay(today: string): { year: number; month: number } {
  const match = DAY.exec(today);
  const [year, month, day] = [Number(match?.[1]), Number(match?.[2]), Number(match?.[3])];
  const real = match !== null && new Date(Date.UTC(year, month - 1, day)).toISOString().startsWith(today);
  // The date goes into DDL as a literal, so anything but a real YYYY-MM-DD stops here.
  if (!real) throw new Error(`today must be a date as YYYY-MM-DD, got a value of ${String(today.length)} characters`);
  return { year, month };
}

/**
 * Creates `observation_YYYY_MM` for the month of `today` and the next one (ERD §5: no default partition, so a
 * month without one rejects every row). `today` is the Europe/Amsterdam date, passed in so that tests control
 * the clock. Returns the names it created; a second call returns none.
 */
export async function ensureObservationPartitions(db: Kysely<Database>, today: string): Promise<string[]> {
  const { year, month } = parseDay(today);
  const months = [firstOfMonth(year, month), firstOfMonth(year, month + 1)];

  const run = async (trx: Kysely<Database>): Promise<string[]> => {
    // IF NOT EXISTS alone is not safe for two callers: both can pass its name check before either commits, and
    // the second then fails on the catalog. The lock makes the second wait and find the partitions there.
    await sql`SELECT pg_advisory_xact_lock(hashtext(${LOCK_KEY}))`.execute(trx);
    const created: string[] = [];
    for (const from of months) {
      const name = `observation_${from.slice(0, 4)}_${from.slice(5, 7)}`;
      const to = firstOfMonth(Number(from.slice(0, 4)), Number(from.slice(5, 7)) + 1);
      const { rows } = await sql<{ found: string | null }>`SELECT to_regclass(${name}) AS found`.execute(trx);
      if (rows[0]?.found !== null) continue;
      await sql`CREATE TABLE IF NOT EXISTS ${sql.id(name)} PARTITION OF observation
        FOR VALUES FROM (${sql.lit(from)}) TO (${sql.lit(to)})`.execute(trx);
      created.push(name);
    }
    return created;
  };

  return db.isTransaction ? run(db) : db.transaction().execute(run);
}
