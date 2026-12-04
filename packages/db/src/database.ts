import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types, type CustomTypesConfig } from 'pg';
import type { Database } from './types';

// A `date` (operating_day) is a calendar day in Europe/Amsterdam. pg's default parser turns it into a Date
// at midnight in the process's own time zone, which moves it to the previous day in any zone east of UTC.
// Set per pool, not with types.setTypeParser, so that no other pg user in the process is affected.
type Parser = (value: string) => unknown;
const typeParsers: CustomTypesConfig = {
  getTypeParser: (oid, format): Parser =>
    oid === types.builtins.DATE ? (value) => value : (types.getTypeParser(oid, format) as Parser),
};

export function createDatabase(databaseUrl: string): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new Pool({ connectionString: databaseUrl, types: typeParsers }) }),
  });
}
