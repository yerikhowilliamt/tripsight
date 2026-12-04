import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { INIT_DIRECTORY, POSTGIS_IMAGE } from './testing/postgis-container';

const compose = readFileSync(path.join(__dirname, '../../../docker-compose.yml'), 'utf8');
// The lines of the postgres service: from its key up to the next line indented less than its settings.
const postgresService = /^ {2}postgres:\n((?: {4,}.*\n)+)/m.exec(compose)?.[1] ?? '';

describe('docker-compose.yml', () => {
  it('runs the same PostGIS image as the test harness', () => {
    expect(/^ {4}image: (\S+)$/m.exec(postgresService)?.[1]).toBe(POSTGIS_IMAGE);
  });

  it('empties the init directory of the postgres service, as the test harness does', () => {
    // The image's init script would install postgis_topology, the tiger geocoder and a template database,
    // none of which the ERD lists. The harness's own test shows what such a database holds.
    expect(postgresService).toContain(`    tmpfs:\n      - ${INIT_DIRECTORY}\n`);
  });
});
