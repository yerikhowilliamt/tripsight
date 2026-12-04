import type { Insertable, Kysely } from 'kysely';
import { createDatabase } from './database';
import { startPostgis, type PostgisContainer } from './testing/postgis-container';
import type { Database, IngestionRunTable } from './types';

function run(overrides: Partial<Insertable<IngestionRunTable>> = {}): Insertable<IngestionRunTable> {
  return {
    kind: 'archive_services',
    source_url: 'https://example.invalid/services-2026-11.csv.gz',
    source_version: '"etag-1"',
    status: 'queued',
    ...overrides,
  };
}

describe('ingestion runs and chunks', () => {
  let postgis: PostgisContainer;
  let db: Kysely<Database>;

  beforeAll(async () => {
    postgis = await startPostgis();
  }, 180_000);

  afterAll(async () => {
    await postgis.stop();
  });

  beforeEach(async () => {
    db = createDatabase(await postgis.createDatabase());
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function insertRun(row: Insertable<IngestionRunTable>): Promise<string> {
    return (await db.insertInto('ingestion_run').values(row).returning('run_id').executeTakeFirstOrThrow()).run_id;
  }

  function insertChunk(runId: string, chunkIndex: number) {
    return db
      .insertInto('ingestion_run_chunk')
      .values({ run_id: runId, chunk_index: chunkIndex, row_count: 10, inserted_count: 10, committed_at: new Date() })
      .execute();
  }

  it.each(['queued', 'running', 'succeeded'] as const)(
    'rejects a second run of the same source version while the first is %s',
    async (status) => {
      await insertRun(run({ status }));

      await expect(insertRun(run())).rejects.toMatchObject({ code: '23505' });
    },
  );

  it('accepts a retry of the same source version when the first run failed', async () => {
    await insertRun(run({ status: 'failed' }));

    await insertRun(run());

    expect(await db.selectFrom('ingestion_run').select('status').orderBy('run_id').execute()).toEqual([
      { status: 'failed' },
      { status: 'queued' },
    ]);
  });

  it('accepts a run that differs only in kind, source URL or source version', async () => {
    await insertRun(run({ status: 'succeeded' }));

    await insertRun(run({ kind: 'archive_disruptions' }));
    await insertRun(run({ source_url: 'https://example.invalid/services-2026-10.csv.gz' }));
    await insertRun(run({ source_version: '"etag-2"' }));

    expect(await db.selectFrom('ingestion_run').select('run_id').execute()).toHaveLength(4);
  });

  it('fills created_at when a run is inserted without it', async () => {
    const runId = await insertRun(run());

    const { created_at } = await db
      .selectFrom('ingestion_run')
      .select('created_at')
      .where('run_id', '=', runId)
      .executeTakeFirstOrThrow();

    expect(created_at).toBeInstanceOf(Date);
  });

  it('rejects a second chunk with the same index in one run and accepts that index in another run', async () => {
    const first = await insertRun(run());
    const second = await insertRun(run({ source_version: '"etag-2"' }));
    await insertChunk(first, 0);

    await expect(insertChunk(first, 0)).rejects.toMatchObject({ code: '23505' });
    await insertChunk(second, 0);
  });

  it('removes the chunks of a run when the run is deleted', async () => {
    const runId = await insertRun(run());
    await insertChunk(runId, 0);
    await insertChunk(runId, 1);

    await db.deleteFrom('ingestion_run').where('run_id', '=', runId).execute();

    expect(await db.selectFrom('ingestion_run_chunk').select('chunk_index').execute()).toEqual([]);
  });

  it('rejects a chunk of a run that does not exist', async () => {
    await expect(insertChunk('999', 0)).rejects.toMatchObject({ code: '23503' });
  });
});
