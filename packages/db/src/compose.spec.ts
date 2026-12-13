import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { parse } from 'yaml';
import { INIT_DIRECTORY, POSTGIS_IMAGE } from './testing/postgis-container';

const root = path.join(__dirname, '../../..');
const compose = readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');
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

interface Service {
  image?: string;
  command?: string[];
  ports?: unknown[];
  network_mode?: string;
  restart?: string;
  healthcheck?: { test?: string | string[]; disable?: boolean };
  logging?: unknown;
  tmpfs?: string[];
  volumes?: string[];
  environment?: Record<string, string>;
}

interface ComposeFile {
  name?: string;
  include?: unknown;
  services: Record<string, Service & { extends?: unknown }>;
  volumes?: Record<string, unknown>;
}

// Parsed, not matched line by line: a `ports` entry hidden behind a blank line must still be seen. `merge: true`
// makes the parser copy a `<<: *anchor` block into its service, as Compose does; without it a `ports` entry that
// arrives through a merge key would be invisible here and still be published.
const production = parse(readFileSync(path.join(root, 'deploy/compose.yml'), 'utf8'), { merge: true }) as ComposeFile;
const services = production.services;

function service(name: string): Service {
  const found = services[name];
  if (found === undefined) throw new Error(`deploy/compose.yml has no service ${name}`);
  return found;
}
const caddyfile = readFileSync(path.join(root, 'deploy/Caddyfile'), 'utf8');

describe('deploy/compose.yml', () => {
  it('runs the same PostGIS image as the test harness and empties its init directory', () => {
    expect(service('postgres').image).toBe(POSTGIS_IMAGE);
    expect(service('postgres').tmpfs).toEqual([INIT_DIRECTORY]);
  });

  // The image's init server listens on the socket only; migrations connect over TCP, so a socket check says
  // healthy about a second before they can connect.
  it('asks postgres over TCP whether it is ready, not over the socket', () => {
    expect([service('postgres').healthcheck?.test].flat().join(' ')).toMatch(/pg_isready -h 127\.0\.0\.1 /);
  });

  // System Design §8: Docker's published ports bypass the host firewall, so a port on any other service is public.
  it('publishes TCP 80 and 443 on caddy and nothing on any other service (System Design §8)', () => {
    const published = Object.entries(services).filter(([, candidate]) => candidate.ports !== undefined);

    expect(published.map(([name]) => name)).toEqual(['caddy']);
    expect(service('caddy').ports).toEqual(['80:80', '443:443']);
  });

  // The parser cannot follow these: another file or another service's definition could bring a `ports` entry.
  it('uses no `extends` and no `include`, so every published port is written in this file', () => {
    expect(production.include).toBeUndefined();
    expect(Object.values(services).map((candidate) => candidate.extends)).toEqual(
      Object.values(services).map(() => undefined),
    );
  });

  it('puts no service on the host network, which would publish every port it listens on', () => {
    expect(Object.values(services).map((candidate) => candidate.network_mode)).toEqual(
      Object.values(services).map(() => undefined),
    );
  });

  it('runs redis with AOF and noeviction, so queue state persists and is never evicted', () => {
    const command = service('redis').command ?? [];

    expect(command[command.indexOf('--appendonly') + 1]).toBe('yes');
    expect(command[command.indexOf('--maxmemory-policy') + 1]).toBe('noeviction');
  });

  // The names come from the file, so a service added later (Grafana Alloy, System Design §3) is held to the same rules.
  it.each(Object.keys(services))(
    'gives %s a restart policy, a health check and a log limit of five 10 MB files',
    (name) => {
      const current = service(name);

      expect(current.restart).toBe('unless-stopped');
      // Compose reads `test: [NONE]` and `disable: true` as no health check at all.
      const test = [current.healthcheck?.test ?? []].flat();
      expect(test.length).toBeGreaterThan(0);
      expect(test[0]).not.toBe('NONE');
      expect(current.healthcheck?.disable).not.toBe(true);
      expect(current.logging).toEqual({ driver: 'json-file', options: { 'max-size': '10m', 'max-file': '5' } });
    },
  );

  // A host that starts on a different project name or without its data volumes starts an empty database.
  it('keeps the project name and mounts the named volumes that hold the data and the certificates', () => {
    expect(production.name).toBe('tripsight-prod');
    expect(service('postgres').volumes).toContain('pg-data:/var/lib/postgresql/data');
    expect(service('redis').volumes).toContain('redis-data:/data');
    expect(service('caddy').volumes).toContain('caddy-data:/data');
    expect(Object.keys(production.volumes ?? {})).toEqual(
      expect.arrayContaining(['pg-data', 'redis-data', 'caddy-data']),
    );
  });

  it('stops Compose before any container starts when a required variable is empty', () => {
    expect(service('postgres').environment?.POSTGRES_PASSWORD).toMatch(/^\$\{POSTGRES_PASSWORD:\?/);
    expect(service('caddy').environment?.API_DOMAIN).toMatch(/^\$\{API_DOMAIN:\?/);
    expect(service('api').image).toMatch(/^\$\{IMAGE_REPO:\?.*\}\/tripsight-api:\$\{TAG:\?.*\}$/);
    expect(service('worker').image).toMatch(/^\$\{IMAGE_REPO:\?.*\}\/tripsight-worker:\$\{TAG:\?.*\}$/);
  });
});

describe('deploy/Caddyfile', () => {
  it('turns HTTP/3 off, so no UDP port is needed', () => {
    expect(caddyfile).toMatch(/servers \{\s+protocols h1 h2\s+\}/);
  });

  it('never routes to the metrics port (System Design §8)', () => {
    expect(caddyfile).not.toContain('9464');
  });
});
