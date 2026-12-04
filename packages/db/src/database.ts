import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types, type CustomTypesConfig } from 'pg';
import type { Database } from './types';

type Parser = (value: string) => unknown;

// pg-types' TypeId enum lists scalar types only, so PostgreSQL's OID of text[] has to be cast to it.
// eslint-disable-next-line @typescript-eslint/no-unsafe-enum-assignment
const TEXT_ARRAY = 1009 as Parameters<typeof types.getTypeParser>[0];
const DATE_ARRAY = 1182;

// A `date` (operating_day) is a calendar day in Europe/Amsterdam. pg's default parser turns it into a Date
// at midnight in the process's own time zone, which moves it to the previous day in any zone east of UTC.
// So a date is kept as its text, and an array of dates as an array of text.
// Set per pool, not with types.setTypeParser, so that no other pg user in the process is affected.
const overrides = new Map<number, Parser>([
  [types.builtins.DATE, (value) => value],
  [DATE_ARRAY, types.getTypeParser(TEXT_ARRAY) as Parser],
]);
const typeParsers: CustomTypesConfig = {
  getTypeParser: (oid, format): Parser => overrides.get(oid) ?? (types.getTypeParser(oid, format) as Parser),
};

export function createDatabase(databaseUrl: string): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new Pool({ connectionString: databaseUrl, types: typeParsers }) }),
  });
}
