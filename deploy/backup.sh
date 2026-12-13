#!/usr/bin/env bash
# Dumps the database, uploads the dump to BACKUP_REMOTE and deletes copies older than 14 days (System Design §8).
# Run on the host, from cron; it works in deploy/. It stops at the first failing step, and the
# retention runs only after an upload that succeeded, so a failing night never costs an older copy.
set -euo pipefail
cd "$(dirname "$0")"

# Pinned by digest, like every other image (System Design §6).
rclone_image='rclone/rclone:1.76.1@sha256:62dae32d3bf7a5d665b6bdb184ae8a154f94a4ef3481de0172d9f25768166134'

fail() { echo "FAIL  $*" >&2; exit 1; }
env_value() { sed -n "s/^$1=//p" .env | tail -1; }

[ -f .env ] || fail "deploy/.env is missing"
remote="${BACKUP_REMOTE:-$(env_value BACKUP_REMOTE)}"
[ -n "$remote" ] || fail "BACKUP_REMOTE is not set in deploy/.env (<rclone remote>:<bucket>)"
# POSTGRES_CONTAINER lets a test or a manual run name the container; the host uses the stack's own.
container="${POSTGRES_CONTAINER:-$(docker compose ps -q postgres)}"
[ -n "$container" ] || fail "the postgres container is not running"

name="tripsight-$(date -u +%Y%m%dT%H%M%SZ).dump"
mkdir -p backups
chmod 700 backups
# Only the RCLONE_* lines go to the rclone container: it must not see POSTGRES_PASSWORD, and the B2 key stays out of
# `ps` because it is not an argument.
rclone_env="$(mktemp)"
trap 'rm -f "$rclone_env" "backups/$name"' EXIT
grep '^RCLONE_' .env > "$rclone_env" || true

echo "==> 1/3 dump $name"
# The whole schema, and the data of every table except the large ones that can be rebuilt (System Design §8). "-and-children" is
# what keeps the data of a partitioned table's partitions out: a partition is a table of its own. A table added
# later is dumped with its data unless it matches one of the two patterns.
docker exec "$container" sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc \
  --exclude-table-data-and-children="archive_*" --exclude-table-data-and-children="stats_*"' > "backups/$name"
[ -s "backups/$name" ] || fail "the dump is empty"

rclone() {
  docker run --rm --user "$(id -u):$(id -g)" --env-file "$rclone_env" -v "$PWD/backups:/backups" "$rclone_image" "$@"
}

echo "==> 2/3 upload to $remote"
rclone copyto "/backups/$name" "$remote/$name"

echo "==> 3/3 delete copies older than 14 days"
# Only files named like a dump: anything else in the bucket is not this script's to delete.
rclone delete --min-age 14d --max-depth 1 --include 'tripsight-*.dump' "$remote"
echo "backed up $name ($(wc -c < "backups/$name" | tr -d ' ') bytes)"
