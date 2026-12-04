import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { migrateToLatest } from '../migrate';
import { createDatabase } from '../database';

// The same image as docker-compose.yml, pinned by digest (System Design §6).
export const POSTGIS_IMAGE =
  'imresamu/postgis:17-3.5@sha256:35fe7dceda62bfe7d2965b0ba78d915ff9f901b5e0466d633ecc58421b5b5210';

export interface PostgisContainer {
  /** A new empty database on this container, migrated unless `migrate` is false. Returns its URL. */
  createDatabase(options?: { migrate?: boolean }): Promise<string>;
  stop(): Promise<void>;
}

// One container per test file. Each test gets its own database so tests never share state.
export async function startPostgis(): Promise<PostgisContainer> {
  const container = await new PostgreSqlContainer(POSTGIS_IMAGE).start();
  let counter = 0;

  return {
    async createDatabase({ migrate = true } = {}) {
      counter += 1;
      const name = `test_${String(counter)}`;
      const admin = new Client({ connectionString: container.getConnectionUri() });
      await admin.connect();
      try {
        // template0, because the image's init script installs postgis into the container's default
        // database: only a database made from template0 shows what our migration does.
        await admin.query(`CREATE DATABASE ${name} TEMPLATE template0`);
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
