import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { POSTGIS_IMAGE } from './testing/postgis-container';

const compose = readFileSync(path.join(__dirname, '../../../docker-compose.yml'), 'utf8');

describe('docker-compose.yml', () => {
  it('runs the same PostGIS image as the test harness', () => {
    const image = /^\s+image: (imresamu\/postgis\S+)$/m.exec(compose)?.[1];

    expect(image).toBe(POSTGIS_IMAGE);
  });

  it('disables the image init script so the database holds only what the migrations create', () => {
    // The script installs postgis_topology, the tiger geocoder and a template database, none of which the ERD lists.
    expect(compose).toMatch(/^\s+tmpfs:\s*\n\s+- \/docker-entrypoint-initdb\.d\s*$/m);
  });
});
