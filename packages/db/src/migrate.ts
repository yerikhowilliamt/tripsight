import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { Kysely } from 'kysely';
import { FileMigrationProvider, Migrator, type MigrationProvider, type MigrationResult } from 'kysely/migration';
import { DatabaseError } from 'pg';
import { loadDatabaseConfig } from './config';
import { createDatabase } from './database';
import type { Database } from './types';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

// The SQLSTATE and the detail name the object or row that failed, which the message alone often does not.
function databaseErrorFields(error: unknown): Record<string, string> {
  const source = error instanceof Error && error.cause !== undefined ? error.cause : error;
  const fields: Record<string, string> = {};
  if (source instanceof DatabaseError) {
    if (source.code !== undefined) fields.code = source.code;
    if (source.detail !== undefined) fields.detail = source.detail;
  }
  return fields;
}

// require, not import(): the compiled output is CommonJS and Jest cannot run import().
const fileProvider = new FileMigrationProvider({
  fs,
  path,
  migrationFolder: path.join(__dirname, 'migrations'),
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  import: (file) => Promise.resolve(require(file) as unknown),
});

/** Applies every pending migration. Throws if one fails; the whole run is then rolled back. */
export async function migrateToLatest<DB>(
  db: Kysely<DB>,
  provider: MigrationProvider = fileProvider,
): Promise<MigrationResult[]> {
  const { error, results } = await new Migrator({ db, provider }).migrateToLatest();
  if (error !== undefined) {
    const failed = results?.find((result) => result.status === 'Error');
    const message = errorMessage(error);
    throw new Error(failed ? `${failed.migrationName}: ${message}` : message, { cause: error });
  }
  return results ?? [];
}

function log(stream: NodeJS.WriteStream, entry: Record<string, string>): void {
  stream.write(`${JSON.stringify(entry)}\n`);
}

/** The command's body. Returns the process exit code: 0 on success, 1 on any failure. */
export async function main(env: NodeJS.ProcessEnv, provider?: MigrationProvider): Promise<number> {
  let db: Kysely<Database> | undefined;
  try {
    db = createDatabase(loadDatabaseConfig(env).databaseUrl);
    for (const result of await migrateToLatest(db, provider)) {
      log(process.stdout, { event: 'migration', name: result.migrationName, status: result.status });
    }
    return 0;
  } catch (error) {
    log(process.stderr, { event: 'migration_failed', message: errorMessage(error), ...databaseErrorFields(error) });
    return 1;
  } finally {
    await db?.destroy();
  }
}

if (require.main === module) {
  void main(process.env).then((code) => {
    process.exitCode = code;
  });
}
