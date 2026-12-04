import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';

// No table types yet: they arrive with the first tables.
export function createDatabase(databaseUrl: string): Kysely<unknown> {
  return new Kysely<unknown>({
    dialect: new PostgresDialect({ pool: new Pool({ connectionString: databaseUrl }) }),
  });
}
