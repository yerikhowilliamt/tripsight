#!/usr/bin/env bash
# Proves that a dump restores: restores it into a throwaway PostgreSQL container, compares the row count of every table
# with the data the dump holds, and removes the container. Run on the host, from deploy/.
#
# Restoring runs the SQL inside the dump as the server's superuser, and the dump comes from the backup bucket, so the
# server it runs on must have nothing to lose: a container from the image of the stack's own postgres (same server
# version), with no network, no bind mount and none of the stack's environment, and with limits on processes, memory,
# CPU and log size so that a hostile dump cannot starve the stack. Its data directory is the image's own anonymous
# volume on the host's disk, like the stack's pg-data: the restored data needs that much free space, the volume goes
# with the container (docker rm -fv), and a run killed by SIGKILL leaves both until the next run removes them. The
# stack's postgres is only read, in a read-only session, to see whether it holds data at all.
set -euo pipefail
cd "$(dirname "$0")"

# The only database name this script accepts. It is the database inside the throwaway container; the name is checked
# before anything else runs, docker included, so that a mistyped target never gets as far as a command.
allowed=tripsight_restore_check
# Unique per run, so that two runs never remove each other's container. The labels find it again: by owner for the
# cleanup of a killed run, by directory so that a caller can tell its own run's container from another's.
container_name="tripsight-restore-check-$$"
restore_user=restore_check

fail() { echo "FAIL  $*" >&2; exit 1; }
[ $# -ge 1 ] && [ $# -le 2 ] || { echo "usage: restore-check.sh <dump> [scratch database: only $allowed]" >&2; exit 1; }
dump="$1"
# ${2-...}, not ${2:-...}: an empty second argument is a wrong name, not a missing one.
scratch="${2-$allowed}"
[ "$scratch" = "$allowed" ] || fail "refusing to use database '$scratch': only $allowed is accepted"
[ -f "$dump" ] || fail "no such dump: $dump"

stack_postgres="${POSTGRES_CONTAINER:-$(docker compose ps -q postgres)}"
[ -n "$stack_postgres" ] || fail "the postgres container is not running"
image="$(docker inspect --format '{{.Config.Image}}' "$stack_postgres")"

work="$(mktemp -d)"
remove_container() { docker rm -fv "$container_name" >/dev/null 2>&1 || true; }
cleanup() { rm -rf "$work"; remove_container; }
trap cleanup EXIT

# What an earlier run that was killed left behind: a container of this script whose owning process is gone. One whose
# process is alive belongs to a run in progress and stays.
# shortcut: kill -0 fails for a live process of another user, so a run by another user loses its container, and a pid
# reused by another process hides a leftover or collides with its name once. Cron is the only caller on the host, so
# there is one user; upgrade when a second user or a parallel caller runs this script.
while read -r id owner; do
  [ -n "$id" ] || continue
  kill -0 "$owner" 2>/dev/null || docker rm -fv "$id" >/dev/null 2>&1 || true
done < <(docker ps -a --filter label=tripsight.restore-check=1 --format '{{.ID}} {{.Label "tripsight.restore-check.pid"}}')
echo "==> start a throwaway server from $image"
# Empty init directory, as in the stack: the image's own init scripts would install PostGIS before the dump does.
# Trust authentication is safe here: there is no network to reach it from.
docker run -d --name "$container_name" --network none --tmpfs /docker-entrypoint-initdb.d \
  --pids-limit 256 --memory 2g --memory-swap 2g --cpus 1 --log-driver json-file --log-opt max-size=10m \
  --label tripsight.restore-check=1 --label "tripsight.restore-check.pid=$$" --label "tripsight.restore-check.dir=$PWD" \
  -e POSTGRES_USER="$restore_user" -e POSTGRES_DB="$scratch" -e POSTGRES_HOST_AUTH_METHOD=trust "$image" >/dev/null
ready=false
# Over TCP on loopback: the init server that runs first listens on the socket only.
for _ in $(seq 60); do
  if docker exec "$container_name" pg_isready -q -h 127.0.0.1 -U "$restore_user" -d "$scratch" 2>/dev/null; then ready=true; break; fi
  sleep 1
done
$ready || fail "the throwaway server did not start"

in_scratch() { docker exec -i "$container_name" "$@"; }

# What the dump holds, from its own data: the number of lines of each COPY block. A block ends only at \. ; a data
# line may itself start with "COPY ". pg_dump reads from one snapshot, so the dump is consistent in itself, which the
# live database (written every 30 s once the capture runs) is not.
# shortcut: a table name that contains "|" or " (" is not parsed correctly (a "|" makes its line compare as ok, a " ("
# a false MISMATCH), and neither the schema nor the plan has one. Upgrade when a table with such a name is added.
in_scratch pg_restore --data-only -f - < "$dump" | awk '
  inside && /^\\\.$/ { print table "|" rows; inside = 0; next }
  inside { rows++; next }
  /^COPY / { table = $0; sub(/^COPY /, "", table); sub(/ (\(.*\) )?FROM stdin;$/, "", table); rows = 0; inside = 1 }' > "$work/dump.counts"

# A dump with no rows at all cannot be compared with anything, and it is what a schema-only dump looks like. Any real
# dump holds the migration table, so no rows while the database has some means the dump lost its data. EXISTS stops at
# the first row of each table, so this does not scan the large ones.
total="$(awk -F'|' '{ sum += $2 } END { print sum + 0 }' "$work/dump.counts")"
source_has_data="$(docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$stack_postgres" \
  sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -tA -f -' <<'SQL'
SELECT coalesce(bool_or(
  (xpath('/row/e/text()', query_to_xml(format('SELECT EXISTS (SELECT 1 FROM ONLY %I.%I) AS e', n.nspname, c.relname), false, true, '')))[1]::text = 'true'
), false)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'r'
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
SQL
)"
if [ "$total" -eq 0 ] && [ "$source_has_data" = t ]; then
  fail "the dump holds no rows, but the database does: it is incomplete"
fi

echo "==> restore $dump"
in_scratch pg_restore -U "$restore_user" -d "$scratch" --exit-on-error --no-owner < "$dump"

echo "==> compare row counts"
# What the restore holds: every ordinary table that is not part of an extension (PostGIS owns spatial_ref_sys),
# counted with ONLY so that a partitioned parent is not counted through its partitions.
in_scratch psql -U "$restore_user" -d "$scratch" -v ON_ERROR_STOP=1 -tA -f - > "$work/restore.counts" <<'SQL'
SELECT format('%I.%I', n.nspname, c.relname) || '|' ||
       (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM ONLY %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p')
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
ORDER BY 1
SQL

# One line per table of either side; a table that only one side has counts as 0 on the other.
awk -F'|' '
  NR == FNR { dump[$1] = $2; seen[$1] = 1; next }
  { restore[$1] = $2; seen[$1] = 1 }
  END {
    for (t in seen) {
      d = (t in dump) ? dump[t] : 0; r = (t in restore) ? restore[t] : 0
      verdict = (d == r) ? "ok" : "MISMATCH"; if (d != r) bad = 1
      print t "  dump=" d "  restore=" r "  " verdict
    }
    exit bad
  }' "$work/dump.counts" "$work/restore.counts" | sort
echo "restore check passed for $dump"
