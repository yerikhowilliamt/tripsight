# Developer Guide: TripSight

**Version:** 1.0 (draft) · **Date:** 2026-12-02 · **Status:** Written before any code exists. Sections marked **Planned** describe what the first milestones will add. The task that adds a command replaces its Planned entry with the real command, copied from `package.json` or the Compose file. When this guide and the scripts disagree, the scripts are right and the guide is corrected.

## 1. Project Overview

TripSight is a public, read-only dashboard for the punctuality of Dutch rail services. It is built on the Rijden de Treinen archive (2019 onward, about 180M stops) and on its own capture of the OVapi GTFS-Realtime feed. Every month it reconciles the live capture against the archive. Each document answers a different question:

| Question | Document |
|---|---|
| What it does and why | [PRD](prd.md) |
| How it is built | [System Design](system-design.md) |
| The schema | [ERD](erd.md) |
| Why the big decisions went the way they did | [ADRs](adrs/README.md) |
| What the domain words mean | [Glossary](glossary.md) |
| How it looks | [Design System](design.md) |

## 2. Getting Started

**Current state:** the workspace, the local Compose stack, `packages/db` (config, migration runner, test harness, and the schema for the reference, live, data-quality and ingestion bookkeeping tables) and the shells of `api` and `worker` exist. The shells serve `health` and `/metrics` only. Queues, loaders, the live poll, public and admin endpoints, the archive and statistics tables, and `apps/web` are still to be built.

**Prerequisites:**
- Node.js 24 LTS and npm.
- Docker with Docker Compose v2. Tests and local runs need it.
- git.
- About 10 GB of free disk for a local sample: a few archive months plus one static GTFS file. A full local backfill needs an estimated 60 GB or more.

**Setup:**
1. `npm ci` at the repository root, which installs every workspace.
2. Copy `.env.example` to `.env`. The values in it are fake and made for local development.
3. `docker compose up -d` starts PostgreSQL + PostGIS (on `127.0.0.1:5434`) and Redis (on `127.0.0.1:6379`). Both bind to the loopback interface only.
4. `npm run db:migrate` rebuilds `packages/db` from a clean `dist/` and applies the pending migrations. A second run applies nothing.
5. `npm run dev` builds once, then runs `tsc -b --watch` and starts `api` and `worker` with `node --watch`, both reading `.env`. `api` answers `GET /health` on `PORT` (3001) and serves `/metrics` on `METRICS_PORT` (9464). `worker` serves `/health` and `/metrics` on 9465, set by the script because both apps read the same `.env`. Ctrl-C stops all three processes. `web` is still to be built (Planned).
6. Load one sample month through the admin endpoint or a CLI script (Planned).

**Environment variables.** `.env.example` lists the variables that exist so far (`DATABASE_URL`, `REDIS_URL`, `PORT`, `METRICS_PORT`, `LOG_LEVEL`) with fake values. The others are planned names. Real values are never committed. Every existing variable is required: a missing or invalid one stops the process with a message that names the variable and never prints its value.

| Variable | Used by | Meaning |
|---|---|---|
| `DATABASE_URL` | api, worker, `db:migrate` | PostgreSQL connection string. Must start with `postgres://` or `postgresql://` |
| `REDIS_URL` | worker (api later, once `admin` enqueues jobs) | Redis connection string for BullMQ. Must start with `redis://` or `rediss://` |
| `PORT` | api | The public HTTP port, which serves `GET /health` |
| `METRICS_PORT` | api, worker | The internal port of `/metrics`, and of the worker's `/health`. The api rejects a value equal to `PORT` |
| `LOG_LEVEL` | api, worker | `fatal`, `error`, `warn`, `info`, `debug` or `trace` |
| `ADMIN_TOKEN` | api | Bearer token for `/admin/*`. A secret |
| `WEB_ORIGIN` | api | The allowed CORS origin of the web app |
| `API_BASE_URL` | web | The API's base URL |
| `FEED_USER_AGENT` | worker | The User-Agent sent to OVapi. Names TripSight and a project URL, never a personal email |
| `FILE_CACHE_DIR` | worker | Where downloaded archive and GTFS files are cached |

## 3. Project Structure

Planned layout (System Design §4):

```
apps/
  api/           NestJS HTTP app: public read endpoints, admin endpoints
  worker/        NestJS standalone app: BullMQ processors, the live-poll scheduler
  web/           Next.js dashboard
packages/
  contracts/     zod schemas for API requests and responses, shared by api and web
  db/            Kysely database types, SQL migrations, shared SQL
docs/            The documents listed in §1
docker-compose.yml   The local development stack
Dockerfile           The api and worker images (targets `api` and `worker`)
deploy/              The production stack: compose.yml, Caddyfile, .env.example, smoke.sh, deploy.sh, check-deploy.sh, backup.sh, restore-check.sh (ADR-0009); backups/ holds a dump only while backup.sh runs and is git-ignored
```

## 4. Tech Stack

| Technology | Used for |
|---|---|
| TypeScript (strict) | All code |
| NestJS | `api` (HTTP) and `worker` (standalone application context) |
| PostgreSQL 17 + PostGIS | All data: tables partitioned by month, station geometry |
| Kysely + `pg` | Type-safe SQL. Migrations through Kysely's `Migrator` ([ADR-0005](adrs/0005-kysely-and-sql-migrations-instead-of-prisma.md)) |
| `pg-copy-streams` | Bulk loads through `COPY` |
| BullMQ + Redis 7 | Job queues and the 30-second poll scheduler ([ADR-0006](adrs/0006-bullmq-for-job-queues.md)) |
| `gtfs-realtime-bindings` | Decoding the GTFS-Realtime protobuf |
| zod | Validating input at trust boundaries, and the shared contracts |
| pino, prom-client | Structured logs and Prometheus metrics |
| Next.js, MapLibre GL, ECharts, shadcn/ui + Tailwind | The dashboard |
| Jest + Testcontainers (`imresamu/postgis`, see System Design §6) | Unit and integration tests against a real database |
| Docker Compose, Caddy, Grafana Alloy | Local and production runtime, TLS, shipping telemetry |
| GitHub Actions, GHCR | CI and container images |

Some packages in this table are not installed yet. Adding each one needs the project owner's approval in the task that introduces it.

## 5. Conventions

**Code:**
- TypeScript `strict`. No `any` and no non-null `!` assertions. Narrow the type, or validate the value.
- Validate input at every trust boundary with zod: HTTP input, environment variables, CSV rows, decoded feed messages.
- All SQL goes through Kysely or its `sql` template, with bound parameters. Never build SQL by joining strings.
- The `admin` module only enqueues jobs and reads run state; it never loads data itself. The `stats` module only reads (ADR-0004).
- Never correct source data. A row that breaks a rule gets a Data Quality Flag (ERD, `data_quality_rule`). Adding a rule means a new migration and a new `DQ-` ID.
- Time:
  - Timestamps are stored as `timestamptz`.
  - `operating_day` is a `date` in Europe/Amsterdam, with GTFS semantics (glossary: Operating Day).
  - Never derive an operating day from a timestamp's UTC date.
- Delays are stored in the unit the source gives: minutes in the archive, seconds in live data. Conversion happens only in rollups and reconciliation.
- Use the glossary's terms in code, in identifiers and in the interface, for example `observation`, not `liveRecord`.
- No leftover `console.log`. Log through pino, with a run or job ID.
- No `TODO`: mark an accepted shortcut with `shortcut: <the limit>, <when to upgrade>`. No skipped or weakened tests.

**Naming:**
- Database: singular `snake_case` table names, as in the ERD.
- Files: `kebab-case.ts`. NestJS classes follow the NestJS suffixes (`*.module.ts`, `*.service.ts`, `*.controller.ts`, `*.processor.ts`).
- Migrations: Kysely's timestamp-prefixed file names, each with a short description.

**Commits:**
- Conventional Commits: `type: subject`, with the task ID in parentheses at the end, for example `feat: load archive chunks idempotently (M1.3)`.
- Types: `feat`, `fix`, `test`, `docs`, `chore`, `refactor`, `perf`, `ci`.

**Branches** follow the same scheme as the author's other projects:
- `main`: what is deployed.
- `dev`: the integration branch.
- `feature/<milestone>-<slug>`, for example `feature/m1-archive-ingestion`.

Creating a branch, like every other git write, needs the project owner's go-ahead.

## 6. Workflow

**Planning and building:**
- Work is planned per milestone and built one task at a time.
- Each task has acceptance criteria, and its plan is approved before any code is written.
- A milestone closes only after its full regression suite passes.

**Approvals:** these changes need the project owner's explicit approval:
- new or upgraded dependencies;
- schema changes beyond the ERD;
- changes to admin access, CORS or rate limits;
- CI changes;
- anything run against production;
- destructive operations;
- git writes.

An approval covers only the items it names.

**Reviews:** independent reviewers check each task in a fresh context. The blind-spot audit runs on a different model from the one that built the task.

**Pull requests:** there is no PR review process yet, because there is a single author. Planned: a PR from the feature branch into `dev` once a milestone is closed, and from `dev` into `main` for a release.

## 7. Running & Testing

**Commands.** Run from the repository root.

| Script (root `package.json`) | Does |
|---|---|
| `npm run dev` | Builds, then watches the sources and restarts `api` and `worker` on every change, against the Compose services and `.env`. The worker's `METRICS_PORT` is set to 9465 by the script. `web` is Planned |
| `npm run lint` | ESLint over the repository (`spikes/` is excluded) |
| `npm run typecheck` | `tsc` without emitting, in every workspace, tests included |
| `npm test` | Unit tests (`*.spec.ts`) |
| `npm run test:integration` | Builds with `tsc -b`, then runs the integration tests (`*.int-spec.ts`), each file on its own Testcontainers containers. The app tests start the built `api` and `worker` as processes. Docker must be running |
| `npm run db:migrate` | Rebuilds from a clean `dist/`, then applies pending migrations to `DATABASE_URL` (read from the environment or from `.env`) |
| `npm run build` | `tsc -b` over the workspaces |

**Container images.** One `Dockerfile` builds both apps; the target picks the app.
- `docker build --target api -t tripsight-api .` and `docker build --target worker -t tripsight-worker .` build them locally. Add `--platform linux/amd64` to get the platform production runs; without it, an Apple Silicon machine builds arm64.
- An image holds the compiled `dist/` and the production dependencies only, and runs as the `node` user. `.dockerignore` is an allowlist: a file the build needs must be added to it.
- A new workspace that `api` or `worker` uses must be named twice in the `Dockerfile`: its `package.json` in the `base` stage and its `dist/` in the `runtime` stage. Without them the image still builds, and fails at start with a missing module.
- The worker image also runs the migrations. Against the production stack, run them from `deploy/`, with the stack's `postgres` running, as a one-off container on the stack's network, where `postgres` resolves: `docker compose run --rm --no-deps -T worker node packages/db/dist/migrate.js`. A bare `docker run` cannot reach the stack's `postgres`, and without `--no-deps` Compose recreates a running `postgres` or `redis` whose entry in `compose.yml` changed.
- CI's `images` job builds both for `linux/amd64` and pushes them as `ghcr.io/<owner>/tripsight-api:<commit SHA>` and `ghcr.io/<owner>/tripsight-worker:<commit SHA>`, the full 40-character SHA. It runs after `check` on every push to `dev` and `main`, and when started by hand (`workflow_dispatch`); never for a pull request.
- The packages are private. Pulling one needs `docker login ghcr.io` with a classic personal access token limited to `read:packages`. The token is typed at the prompt and never written to a file of the repository.

**Production stack.** `deploy/` holds what the host runs; the local `docker-compose.yml` stays the development stack.
- `deploy/compose.yml` runs `postgres`, `redis`, `api`, `worker` and `caddy` under the project name `tripsight-prod`, from the images above. Only `caddy` publishes ports, TCP 80 and 443; HTTP/3 (UDP 443) is off. Docker's published ports bypass the host firewall, so the spec in `packages/db/src/compose.spec.ts` fails if any other service gets a `ports` entry. Every service restarts unless stopped, has a health check and keeps at most five 10 MB log files.
- Variables come from `deploy/.env`, copied from `deploy/.env.example` (the file is git-ignored). Compose stops before any container starts if one of the first four is empty:

| Variable | Meaning |
|---|---|
| `IMAGE_REPO` | The registry path of the images without the image name, `ghcr.io/<owner>` |
| `TAG` | The full commit SHA of the images to run |
| `API_DOMAIN` | The host name Caddy serves and gets a certificate for. `localhost` for a local run |
| `POSTGRES_PASSWORD` | The database password. It goes into a URL, so use letters and digits only |
| `LOG_LEVEL` | Optional, default `info` |

- `DATABASE_URL` and `REDIS_URL` are built inside `compose.yml`. The stack itself runs no migrations: `deploy/deploy.sh` runs them (next block).
- `deploy/smoke.sh` starts the stack with `docker compose up -d --wait`, then checks that `https://$API_DOMAIN/health` answers 200 through Caddy, that `/metrics` does not, that 5432, 6379, 9464, 3001 and 2019 are not published, and that Caddy started no HTTP/3 listener. It stops at the first failure. For `localhost` it trusts Caddy's own root certificate, so the TLS check stays real. A port that answers but that this stack does not publish (a PostgreSQL installed on the machine) is reported as a note, not a failure.
- Local run: tag locally built images, for example `docker tag tripsight-api local/tripsight-api:smoke` (and the worker), set `IMAGE_REPO=local`, `TAG=smoke`, `API_DOMAIN=localhost` in `deploy/.env`, make sure ports 80 and 443 are free (the development stack does not use them), then run `deploy/smoke.sh`. Stop the stack with `docker compose down` in `deploy/`. Never add `-v`: it deletes the database volume.
- To check the `linux/amd64` images from GHCR on an Apple Silicon machine, run `docker login ghcr.io`, pull the amd64 variant of each public image first (`docker pull --platform linux/amd64 <image>`: Compose keeps a local arm64 copy and then refuses the platform), then run `DOCKER_DEFAULT_PLATFORM=linux/amd64 COMPOSE_PROJECT_NAME=<another name> IMAGE_REPO=ghcr.io/<owner> TAG=<sha> deploy/smoke.sh`. Another project name keeps the volumes of the arm64 run apart. Everything runs under emulation, so the start takes about a minute and a half.

**Deploy and rollback.** `deploy/deploy.sh` runs on the host and works in `deploy/`; `deploy/.env` must already hold `IMAGE_REPO`, `API_DOMAIN` and `POSTGRES_PASSWORD`. It needs no `TAG`: the script sets it.
- `./deploy.sh <tag>` takes the full commit SHA of an image CI pushed. It stops at the first failing step:
  1. `docker compose pull api worker`: both images of the tag.
  2. `docker compose up -d --wait --no-recreate postgres redis` (starts them only if they do not exist, as on the first deploy), then `docker compose run --rm --no-deps -T worker node packages/db/dist/migrate.js`: the migrations, from the new worker image.
  3. Writes `TAG` and `PREVIOUS_TAG` (the tag that was running) to `deploy/.env`.
  4. `./smoke.sh`: `docker compose up -d --wait`, then the checks of the smoke above, `https://$API_DOMAIN/health` included.
- Steps 1 and 2 run before the running containers or `deploy/.env` are touched. A tag that does not exist, or a migration that fails, leaves the running release serving, even when the new `compose.yml` changes `postgres` or `redis`: those changes are applied by the restart in step 4. Deploying the tag that already runs keeps the old `PREVIOUS_TAG`.
- `./deploy.sh --rollback` deploys `PREVIOUS_TAG` again: the same steps without the migrations. It changes the images only, never `compose.yml`. If step 3 or 4 of a deploy fails, run it to go back; it does not run by itself, so that its cause is not hidden. If the failure comes from a changed `compose.yml`, the rollback runs the same file and fails the same way: copy the previous `deploy/` to the host first (checklist step 5, from the earlier commit), then run `./deploy.sh --rollback`.
- **The migration rule.** Migrations are forward only. A rollback changes the images and never the schema, so every migration must keep working with the release before it: add a column or table first, and remove the old one a release later. Kysely refuses to run a worker image that lacks a migration the database already holds, so a rollback never runs migrations.
- `deploy/check-deploy.sh` proves this on the development machine, against a throwaway `registry:2` on `127.0.0.1:5050`, in the Compose project `tripsight-deploy-check` (never `tripsight-prod`; it needs ports 80, 443 and 5050 free). It builds tag A from the repository, tag B with one more migration and tag C with a migration that throws, then plays: deploy A, deploy B, deploy B again, roll back, deploy a tag that does not exist, deploy C (with `postgres` and `redis` changed in the copy of `compose.yml`), and wrong arguments. For each it prints the tag before and after, whether the containers changed, the rows of `kysely_migration`, `deploy/.env` and the health check, and it exits 1 if any check fails. It removes its containers, volumes, registry (with its volume) and image tags when it ends.

**Backup and restore.** `deploy/backup.sh` and `deploy/restore-check.sh` run on the host, in `deploy/`, against the stack's `postgres`. They need `deploy/.env` to hold the variables below (fake examples in `deploy/.env.example`); only the `RCLONE_*` lines reach the rclone container, so `POSTGRES_PASSWORD` does not.

| Variable | Meaning |
|---|---|
| `BACKUP_REMOTE` | `<rclone remote>:<bucket>`; `b2:` is the remote that the `RCLONE_CONFIG_B2_*` lines define |
| `RCLONE_CONFIG_B2_TYPE`, `RCLONE_CONFIG_B2_ACCOUNT`, `RCLONE_CONFIG_B2_KEY` | The Backblaze B2 remote and an application key limited to the one bucket. The key lives only in the host's `.env` |
| `RCLONE_B2_HARD_DELETE` | `true`: a deleted copy is deleted for real, not hidden as an old version that still counts against the free 10 GB |

- `./backup.sh` runs three steps and stops at the first that fails: (1) `pg_dump -Fc` inside the `postgres` container, with the whole schema and the data of every table except `archive_*` and `stats_*` (`--exclude-table-data-and-children`: a partition is a table of its own, so the option must name the children too); a table added later is dumped with its data unless it matches one of the two patterns; (2) `rclone copyto` of `tripsight-<UTC time>.dump` to `BACKUP_REMOTE`, with the rclone image pinned by digest at the top of the script; (3) `rclone delete --min-age 14d` of the dumps there, which only a successful upload reaches, so a failing night never costs an older copy. The local copy is removed when the script ends, whatever the outcome.
- **Schedule.** Cron at 02:30 UTC. Cron on Ubuntu has no time-zone setting for one entry, so check first that the host runs UTC: `timedatectl show -p Timezone --value` must print `Etc/UTC` or `UTC`. As the user that runs Docker, `crontab -e`:
  ```
  30 2 * * * cd /home/<user>/deploy && ./backup.sh 2>&1 | logger -t tripsight-backup
  ```
  The result is in `journalctl -t tripsight-backup`. Nothing alerts on a failed night until alerting is set up.
- **Restore check.** `./restore-check.sh <dump>` restores the dump into a throwaway PostgreSQL container and compares the row count of every table with what the dump itself holds (one line per table, `ok` or `MISMATCH`). Restoring runs the SQL inside the dump as the server's superuser, and the dump comes from the bucket, so the container is started from the image of the stack's own `postgres` (same server version) with `--network none`, no bind mount, none of the stack's environment, and limits of 256 processes, 2 GB of memory (no swap), 1 CPU and 10 MB of log, and is removed when the script ends, also when it fails. Its data directory is the image's own anonymous volume on the host's disk, like `pg-data`: the restored data needs that much free space, the volume is removed with the container, and a run killed by `SIGKILL` leaves both until the next run removes them (it removes a container of this script whose process is gone, and leaves one whose process is alive; the check is made as the same user that runs the script, so run it always as one user, the one of the cron entry). The stack's `postgres` is only read, in a read-only session, to see whether it holds data: a dump with no rows at all while the database has some (a schema-only dump) fails. The dump's own data is the reference for the counts because the real database keeps changing once the live capture writes to it, so the check proves that the dump restores completely, not that it holds every row of the database at this moment. The script accepts only the database name `tripsight_restore_check` (the second argument exists so that this can be shown) and refuses any other name before it runs a single command. It exits 1 on any mismatch. `archive_*` and `stats_*` appear with `dump=0 restore=0`: they exist in the restore without rows. It needs about 10 seconds to start the container, and the image of the running `postgres` must be on the host (it is).
- To check the newest copy on the remote, as the user that runs Docker, in `deploy/`:
  ```
  RCLONE_IMAGE="$(sed -n "s/^rclone_image='\(.*\)'/\1/p" backup.sh)"
  REMOTE="$(sed -n 's/^BACKUP_REMOTE=//p' .env)"
  rc() { docker run --rm --user "$(id -u):$(id -g)" --env-file <(grep '^RCLONE_' .env) -v "$PWD/backups:/backups" "$RCLONE_IMAGE" "$@"; }
  mkdir -p backups && rc lsf "$REMOTE"
  rc copyto "$REMOTE/<name from the list>" "/backups/<name>"
  ./restore-check.sh "backups/<name>" && rm "backups/<name>"
  ```
- **Restoring for real** (after a loss of data or of the host) deletes whatever is in the target database, so it needs the project owner's approval each time. On a host with the stack's `postgres` up and an empty `tripsight` database (before the first migration): `docker compose up -d --wait postgres`, then `docker exec -i "$(docker compose ps -q postgres)" sh -c 'exec pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error --no-owner' < backups/<name>`, then `./deploy.sh <tag>`. The dump carries `kysely_migration`, so the migrations that ran are not run again. After a restore `archive_*` and `stats_*` are empty although the archive runs are still `succeeded`. Reloading the archive after a loss of the host (the file cache is lost with it) is decided before the archive backfill starts; this guide describes no archive reload step. A move to another host does not use this dump (System Design §8).
- The tests are `packages/db/src/backup.int-spec.ts`, on a PostGIS container, with a local folder as the rclone remote. No test calls B2.

**First deploy on a new host** (the first production deploy). Every step runs on the host or changes a resource outside this repository, so each one needs the project owner's approval before it runs.
1. Key-only SSH: copy the public key, then put these three lines in `/etc/ssh/sshd_config.d/00-keys-only.conf`: `PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `PermitRootLogin prohibit-password`. The `00-` prefix matters: sshd takes the first value it reads, in file name order, so an image file such as `50-cloud-init.conf` that allows passwords would otherwise win. Run `sudo sshd -t && sudo systemctl reload ssh`, then `sudo sshd -T | grep -Ei 'passwordauthentication|kbdinteractiveauthentication|permitrootlogin'`, which must show `no`, `no` and `prohibit-password`. Keep the first session open until a second one logs in with the key.
2. Firewall: `sudo ufw default deny incoming`, `sudo ufw allow 22/tcp`, `sudo ufw allow 80/tcp`, `sudo ufw allow 443/tcp`, `sudo ufw enable`. Docker's published ports bypass it, so the stack publishes only 80 and 443 (System Design §8).
3. Docker Engine and the Compose plugin from Docker's own apt repository (Ubuntu; check Docker's install page for the current commands before running them):
   ```
   sudo apt-get update && sudo apt-get install -y ca-certificates curl rsync
   sudo install -m 0755 -d /etc/apt/keyrings
   sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
   echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list
   sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
   sudo usermod -aG docker <user>
   ```
   Log out and in again. Steps 4 and 8 run as that same `<user>` without `sudo`: `docker login` keeps the GHCR credentials in that user's `~/.docker/config.json`, and another user, or `sudo`, would not find them.
4. `docker login ghcr.io` with the classic token limited to `read:packages`, typed at the prompt.
5. From the development machine: `rsync -a --exclude .env deploy/ <user>@<host>:deploy/`. Never `scp -r deploy`: it copies `deploy/.env` too, and an update would replace the host's `.env`, the only copy of its `POSTGRES_PASSWORD` and `PREVIOUS_TAG`, with the development one. `--exclude .env` keeps the host's `.env` out of the copy and out of any deletion. No `--delete`: it would also remove files that exist only in the host's `deploy/`. Updating the scripts later is the same command.
6. On the host: `cp .env.example .env`, then set `IMAGE_REPO=ghcr.io/<owner>`, `API_DOMAIN=<the domain>` and `POSTGRES_PASSWORD` (letters and digits, for example `openssl rand -hex 24`). The file never leaves the host.
7. The DNS `A` record of `API_DOMAIN` points at the host, and Caddy can get its certificate only once it does.
8. `./deploy.sh <full commit SHA>`, from `deploy/`.
9. From the development machine, scan all TCP ports of the host with `nmap` (a pinned image, chosen in that task): only 22, 80 and 443 may be open. Then try a password login, `ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password <user>@<host>`, which must end in `Permission denied (publickey)`. Then check `https://<domain>/health` answers 200 and `/metrics` does not.
10. Backups: set `BACKUP_REMOTE` and the `RCLONE_CONFIG_B2_*` lines in the host's `.env` (the bucket and its key are the owner's). Run `./backup.sh` once by hand, then the restore check on that copy (the block above), and only then add the cron entry.

**Testing rules:**
- Database guarantees are proven against real PostgreSQL + PostGIS through Testcontainers. Never mock them, and never use SQLite. These guarantees are: idempotent loads, resumable chunks, the conditional live upsert, partition routing and constraints.
- Concurrency claims, such as "polls never overlap" or "a resumed run never double-loads", need tests that force the interleaving with explicit barriers, never sleeps or races left to chance.
- External effects (the archive download, the feed HTTP request, a crash in the middle of a chunk) are tested by injecting the fault at the boundary.
- Time-zone logic is tested on the switches to and from daylight saving time, and on services that cross midnight.
- Performance claims are written up with `EXPLAIN (ANALYZE, BUFFERS)` output and the size of the dataset they were measured on.

## 8. Common Pitfalls

- **The 1440-minute delay.**
  - The archive has stops with delays of exactly 1440 minutes on trains that cross midnight. They are artefacts, not real delays: DQ-001 flags them.
  - If your own code produces one, the bug is in how it derives the operating day.
- **`trip_id` is not a train number.**
  - Live data and the static GTFS use GTFS IDs. The train number comes from `trips.txt` `trip_short_name`, and the station code comes from `stops.txt` `zone_id` (`IFF:<code>`, uppercased).
  - Unmapped entries go to `live_unmapped`; never drop them.
- **A partitioned table needs its partition.**
  - There is no default partition, so inserting a row for a month without one fails.
  - Archive runs create the partitions for their period, and a monthly job creates them for observations.
- **`ON CONFLICT DO NOTHING` hides re-published data.** A corrected archive file does not update rows that already exist (ERD OQ-3). Reloading a month is a destructive operation that needs approval.
- **Be polite to OVapi.** Never poll faster than every 30 s. Always send `If-None-Match` and the configured User-Agent. The feed's terms allow it to block clients that misbehave.
- **The static GTFS is about 280 MB zipped and about 1.3 GB unzipped for `stop_times.txt` alone.** TripSight never reads `stop_times.txt`. Stream the zip and read only `agency`, `routes`, `trips` and `stops`.
- **Production runs on amd64 first.** The Contabo VPS is `linux/amd64`, and CI builds images for that platform only. An `arm64` build is added before the move to Oracle (ADR-0009). An image built locally on Apple Silicon is arm64, so test what production runs with `--platform linux/amd64`.
- **Rollups come after the measurement.** Build a statistics endpoint against the raw tables first and measure it. Add rollups and indexes after that, so that the before/after numbers exist (System Design §7).

## 9. Where to Go for More

| Document | Covers |
|---|---|
| [PRD](prd.md) | Goals, requirements FR-1 to FR-14 and NFR-1 to NFR-9, open questions |
| [System Design](system-design.md) | Components, data flow, technology trade-offs, security, risks |
| [ERD](erd.md) | Tables, keys, partitions, indexes, data-quality rules |
| [ADRs](adrs/README.md) | The eight foundation decisions and their alternatives |
| [Glossary](glossary.md) | The domain terms, and the words to avoid |
| [Design System](design.md) | Tokens, typography, component states, accessibility |
