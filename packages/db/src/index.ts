export { loadDatabaseConfig } from './config';
export { createDatabase } from './database';
export { ensureObservationPartitions } from './partitions';
export type * from './types';
// migrateToLatest is not exported: only `npm run db:migrate` applies migrations, never an app at start,
// so that two processes starting together cannot race on the schema.
