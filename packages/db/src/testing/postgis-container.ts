import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { migrateToLatest } from '../migrate';
import { createDatabase } from '../database';

// The same image as docker-compose.yml, pinned by digest (System Design §6).
export const POSTGIS_IMAGE =
  'imresamu/postgis:17-3.5@sha256:35fe7dceda62bfe7d2965b0ba78d915ff9f901b5e0466d633ecc58421b5b5210';

// Emptied, as in docker-compose.yml, so that only migrations create objects: the image's init script would
// otherwise install extensions, schemas and a template database that the ERD does not list.
export const INIT_DIRECTORY = '/docker-entrypoint-initdb.d';

export interface PostgisContainer {
  /** The database the image's entrypoint created, as Compose's is. The harness never migrates it. */
  readonly ownDatabaseUrl: string;
  /** A new empty database on this container, migrated unless `migrate` is false. Returns its URL. */
  createDatabase(options?: { migrate?: boolean }): Promise<string>;
  stop(): Promise<void>;
}

// One container per test file. Each test gets its own database so tests never share state.
export async function startPostgis(): Promise<PostgisContainer> {
  const container = await new PostgreSqlContainer(POSTGIS_IMAGE).withTmpFs({ [INIT_DIRECTORY]: '' }).start();
  let counter = 0;

  return {
    ownDatabaseUrl: container.getConnectionUri(),
    async createDatabase({ migrate = true } = {}) {
      counter += 1;
      const name = `test_${String(counter)}`;
      const admin = new Client({ connectionString: container.getConnectionUri() });
      await admin.connect();
      try {
        await admin.query(`CREATE DATABASE ${name}`);
      } finally {
        await admin.end();
      }

      const url = new URL(container.getConnectionUri());
      url.pathname = `/${name}`;
      if (migrate) {
        const db = createDatabase(url.toString());
        try {
          await migrateToLatest(db);
        } finally {
          await db.destroy();
        }
      }
      return url.toString();
    },
    async stop() {
      await container.stop();
    },
  };
}
