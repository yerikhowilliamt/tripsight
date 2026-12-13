#!/usr/bin/env bash
# Plays deploy.sh through seven scenarios on this machine, against a throwaway local registry, and prints for each
# one the tag before and after, the containers, the migration rows and the health check. Exits 1 if any check fails.
# Needs Docker and ports 80, 443 and 5050 free. It touches only its own Compose project, registry and image tags.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(dirname "$here")"

# Tests only. Pinned by digest, like every other image (System Design §6).
registry_image='registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373'
registry_name=tripsight-deploy-check-registry
# Loopback addresses are insecure registries by default, so no daemon setting changes.
registry=127.0.0.1:5050
export COMPOSE_PROJECT_NAME=tripsight-deploy-check
# deploy.sh sets the real TAG itself; Compose only needs some value to read the file for ps, exec and cp.
export TAG=unused

work=""
cleanup() {
  # By label, so it also removes what a run that was interrupted left behind. Never another project.
  local filter="label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
  docker ps -aq --filter "$filter" | xargs docker rm -f >/dev/null 2>&1 || true
  docker volume ls -q --filter "$filter" | xargs docker volume rm >/dev/null 2>&1 || true
  docker network ls -q --filter "$filter" | xargs docker network rm >/dev/null 2>&1 || true
  docker rm -fv "$registry_name" >/dev/null 2>&1 || true
  docker images --format '{{.Repository}}:{{.Tag}}' | grep -E "^$registry/tripsight-(api|worker):check-" \
    | xargs docker rmi >/dev/null 2>&1 || true
  if [ -n "$work" ]; then rm -rf "$work"; fi
}
trap cleanup EXIT
cleanup
work="$(mktemp -d)"

echo "== images: A is the repository as it is, B adds a no-op migration, C adds one that throws"
docker run -d --name "$registry_name" -p "$registry:5000" "$registry_image" >/dev/null
for _ in $(seq 20); do curl -sf "http://$registry/v2/" >/dev/null && break; sleep 0.5; done
curl -sf "http://$registry/v2/" >/dev/null || { echo "FAIL  the local registry does not answer on $registry"; exit 1; }

docker build -q --target api -t "$registry/tripsight-api:check-a" "$repo" >/dev/null
docker build -q --target worker -t "$registry/tripsight-worker:check-a" "$repo" >/dev/null
# The migration names sort after every real one, now and later, which Kysely requires (a migration added after the
# last executed one must sort after it); C is built on B because B's migration
# is in the database by then, and a worker that lacks it would fail for that reason instead of the injected one.
derive() {
  local base=$1 name=$2 body=$3 new=$4 context
  context="$(mktemp -d)"
  echo "$body" > "$context/migration.js"
  printf 'FROM %s\nCOPY migration.js packages/db/dist/migrations/%s.js\n' "$registry/tripsight-worker:check-$base" "$name" \
    | docker build -q -t "$registry/tripsight-worker:check-$new" -f - "$context" >/dev/null
  rm -rf "$context"
}
derive a 99991231000000_check_noop 'exports.up = async () => {}; exports.down = async () => {};' b
derive b 99991231000100_check_fails 'exports.up = async () => { throw new Error("injected failure"); }; exports.down = async () => {};' c
for t in b c; do docker tag "$registry/tripsight-api:check-a" "$registry/tripsight-api:check-$t"; done
for t in a b c; do
  docker push -q "$registry/tripsight-api:check-$t" >/dev/null
  docker push -q "$registry/tripsight-worker:check-$t" >/dev/null
done
# Without the local tags the pull in deploy.sh really goes to the registry. check-missing is never pushed.
docker images --format '{{.Repository}}:{{.Tag}}' | grep -E "^$registry/tripsight-(api|worker):check-" | xargs docker rmi >/dev/null

# A copy of what the host gets: the scripts and the stack, with a fake .env.
cp "$here/compose.yml" "$here/Caddyfile" "$here/deploy.sh" "$here/smoke.sh" "$work/"
printf 'IMAGE_REPO=%s\nAPI_DOMAIN=localhost\nPOSTGRES_PASSWORD=check-deploy-fake-password\nLOG_LEVEL=info\n' "$registry" > "$work/.env"
cd "$work"

running_tag() {
  local container image
  container="$(docker compose ps -q api)"
  if [ -z "$container" ]; then echo none; return; fi
  image="$(docker inspect --format '{{.Config.Image}}' "$container")"
  echo "${image##*:}"
}
containers() { docker compose ps -q | sort | tr '\n' ' '; }
rows() { docker compose exec -T postgres psql -U tripsight -d tripsight -tAc 'select count(*) from kysely_migration' 2>/dev/null || echo -; }
env_tags() { echo "TAG=$(sed -n 's/^TAG=//p' .env) PREVIOUS_TAG=$(sed -n 's/^PREVIOUS_TAG=//p' .env)"; }
health() {
  [ -s root.crt ] || docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt root.crt >/dev/null 2>&1 || true
  curl -s -o /dev/null -w '%{http_code}' --max-time 10 --cacert root.crt https://localhost/health || true
}
# Whether out.log, the last deploy.sh output, matches a pattern.
logged() { if grep -q "$1" out.log; then echo yes; else echo no; fi; }
exit_kind() { if [ "$1" -eq 0 ]; then echo zero; else echo nonzero; fi; }

failures=0
check() {
  if [ "$2" = "$3" ]; then echo "     PASS  $1"; else echo "     FAIL  $1: got '$2', expected '$3'"; failures=$((failures + 1)); fi
}

# Runs deploy.sh and fills the b_* (before) and a_* (after) variables.
scenario() {
  local title=$1
  shift
  b_tag="$(running_tag)"; b_ids="$(containers)"; b_rows="$(rows)"; b_env="$(env_tags)"
  set +e
  ./deploy.sh "$@" > out.log 2>&1
  code=$?
  set -e
  a_tag="$(running_tag)"; a_ids="$(containers)"; a_rows="$(rows)"; a_env="$(env_tags)"; a_health="$(health)"
  local ids=unchanged
  [ "$a_ids" = "$b_ids" ] || ids=changed
  echo "== $title"
  echo "   exit $code | tag $b_tag -> $a_tag | containers $ids | migration rows $b_rows -> $a_rows | $a_env | health $a_health"
}
# What a failed deploy must leave alone: the running release and its record.
untouched() {
  check "the running tag is unchanged" "$a_tag" "$b_tag"
  check "the containers are unchanged" "$a_ids" "$b_ids"
  check "the migration rows are unchanged" "$a_rows" "$b_rows"
  check "deploy/.env is unchanged" "$a_env" "$b_env"
  check "health answers 200" "$a_health" 200
}

scenario "1 deploy A on an empty stack" check-a
check "exit" "$(exit_kind "$code")" zero
check "tag is A" "$a_tag" check-a
check "the migrations ran" "$([ "$a_rows" -gt 0 ] 2>/dev/null && echo yes || echo no)" yes
check "health answers 200" "$a_health" 200
rows_a="$a_rows"

scenario "2 deploy B (one more migration)" check-b
check "exit" "$(exit_kind "$code")" zero
check "tag is B" "$a_tag" check-b
check "one migration was added" "$a_rows" "$((rows_a + 1))"
check "A is remembered as the previous tag" "$a_env" "TAG=check-b PREVIOUS_TAG=check-a"
check "health answers 200" "$a_health" 200

# The tag that already runs, deployed again (the way out of a step 4 that failed for a passing reason): the
# previous tag must survive, or the next rollback goes nowhere.
scenario "3 deploy B again while B runs" check-b
check "exit" "$(exit_kind "$code")" zero
check "tag is B" "$a_tag" check-b
check "no migration was added" "$a_rows" "$b_rows"
check "the previous tag is still A" "$a_env" "TAG=check-b PREVIOUS_TAG=check-a"
check "health answers 200" "$a_health" 200

scenario "4 roll back to A" --rollback
check "exit" "$(exit_kind "$code")" zero
check "tag is A again" "$a_tag" check-a
check "no migration ran" "$a_rows" "$b_rows"
check "health answers 200" "$a_health" 200

scenario "5 deploy a tag that does not exist" check-missing
check "exit" "$(exit_kind "$code")" nonzero
# It must be the pull that fails: the migration step would fail on a missing image too, but only after the pull passed.
check "it stopped at step 1" "$(logged '1/4')$(logged '2/4')" yesno
untouched

# A compose.yml that changes postgres and redis, as a new release might: a failed deploy must still leave them alone.
sed -i.bak 's/interval: 5s/interval: 6s/' compose.yml
# If the pattern stops matching (the file changed), nothing is tested here and the scenario would pass for nothing.
check "the copy of compose.yml was changed" "$(cmp -s compose.yml compose.yml.bak && echo same || echo changed)" changed
scenario "6 deploy a tag whose migration throws, with postgres and redis changed in compose.yml" check-c
check "exit" "$(exit_kind "$code")" nonzero
check "the failure is the injected migration" "$(logged check_fails)" yes
untouched

echo "== 7 wrong arguments"
for arguments in "" "--bogus" "a;b" "check-a extra"; do
  b_ids="$(containers)"; b_env="$(env_tags)"
  set +e
  # shellcheck disable=SC2086
  ./deploy.sh $arguments > out.log 2>&1
  code=$?
  set -e
  echo "   args '$arguments': exit $code"
  check "exit" "$(exit_kind "$code")" nonzero
  check "usage is printed" "$(logged '^usage:')" yes
  check "the containers are unchanged" "$(containers)" "$b_ids"
  check "deploy/.env is unchanged" "$(env_tags)" "$b_env"
done

if [ "$failures" -ne 0 ]; then echo "FAIL  $failures check(s) failed"; exit 1; fi
echo "PASS  all seven scenarios"
