import * as entryPoint from './index';

describe('package entry point', () => {
  // Only `npm run db:migrate` applies migrations: an app that imports the package must not reach the migrator.
  it('exports the database factory, the partition job and the config loader, and no migration entry point', () => {
    expect(Object.keys(entryPoint).sort()).toEqual(['createDatabase', 'ensureObservationPartitions', 'loadDatabaseConfig']);
  });
});
