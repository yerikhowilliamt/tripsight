#!/usr/bin/env bash
# Proves that a dump restores: restores it into a scratch database on the running postgres, compares the row count of
# every table with the data the dump holds, and drops the scratch database. It never connects to, reads or
# writes the real database. Run on the host, from deploy/.
set -euo pipefail
cd "$(dirname "$0")"

# The only database this script may create and drop. A restore or a drop aimed at any other name could destroy data,
# so the name is checked before anything else runs, docker included.
allowed=tripsight_restore_check

fail() { echo "FAIL  $*" >&2; exit 1; }
[ $# -ge 1 ] && [ $# -le 2 ] || { echo "usage: restore-check.sh <dump> [scratch database: only $allowed]" >&2; exit 1; }
dump="$1"
scratch="${2:-$allowed}"
[ "$scratch" = "$allowed" ] || fail "refusing to use database '$scratch': only $allowed may be created and dropped"
[ -f "$dump" ] || fail "no such dump: $dump"

container="${POSTGRES_CONTAINER:-$(docker compose ps -q postgres)}"
[ -n "$container" ] || fail "the postgres container is not running"

# $POSTGRES_USER is the container's own; the connection is the container's local socket.
psql_in() { docker exec -i "$container" sh -c 'exec psql -U "$POSTGRES_USER" -d "$1" -v ON_ERROR_STOP=1 -tA -f -' sh "$@"; }
drop_scratch() { echo "DROP DATABASE IF EXISTS $allowed WITH (FORCE)" | psql_in postgres >/dev/null; }

work="$(mktemp -d)"
cleanup() {
  rm -rf "$work"
  drop_scratch || echo "WARN  could not drop $allowed: drop it by hand" >&2
}
trap cleanup EXIT

drop_scratch  # what an earlier run that was killed left behind
echo "CREATE DATABASE $allowed" | psql_in postgres >/dev/null

echo "==> restore $dump into $allowed"
docker exec -i "$container" sh -c 'exec pg_restore -U "$POSTGRES_USER" -d "$1" --exit-on-error --no-owner' sh "$allowed" < "$dump"

echo "==> compare row counts"
# What the dump holds, from its own data: the number of lines of each COPY block. Not the source database, which keeps
# changing once the live capture writes to it. pg_dump reads from one snapshot, so the dump is consistent in itself.
docker exec -i "$container" pg_restore --data-only -f - < "$dump" | awk '
  /^COPY / { table = $2; rows = 0; inside = 1; next }
  inside && /^\\\.$/ { print table "|" rows; inside = 0; next }
  inside { rows++ }' > "$work/dump.counts"

# What the restore holds: every ordinary table that is not part of an extension (PostGIS owns spatial_ref_sys),
# counted with ONLY so that a partitioned parent is not counted through its partitions.
psql_in "$allowed" > "$work/restore.counts" <<'SQL'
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
