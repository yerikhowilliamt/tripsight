#!/usr/bin/env bash
# Deploys one image tag, or rolls back to the previous one. Run on the host, from anywhere; it works in deploy/.
# Everything that can fail (pull, migrations) runs before the running containers or deploy/.env are touched, so a
# failure leaves the old release serving. A changed postgres or redis service in compose.yml is applied only by the
# restart in step 4. It stops at the first failing step.
set -euo pipefail
cd "$(dirname "$0")"

usage() {
  echo "usage: deploy.sh <tag>      deploy the images of <tag>: pull, migrate, restart, check"
  echo "       deploy.sh --rollback  deploy the previous tag again, without running migrations"
  exit 1
}

env_value() { sed -n "s/^$1=//p" .env | tail -1; }

# The tag becomes part of an image name and is written to .env, so accept only what a Docker tag may hold.
tag_pattern='^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$'
rollback=false
case "${1:-}" in
  --rollback) [ $# -eq 1 ] || usage; rollback=true ;;
  "" | -*) usage ;;
  *) [ $# -eq 1 ] && [[ "$1" =~ $tag_pattern ]] || usage ;;
esac

[ -f .env ] || { echo "FAIL  deploy/.env is missing: copy .env.example and fill it in"; exit 1; }

if $rollback; then
  target="$(env_value PREVIOUS_TAG)"
  [ -n "$target" ] || { echo "FAIL  no previous tag is remembered in deploy/.env: nothing to roll back to"; exit 1; }
else
  target="$1"
fi
# Shell variables override .env in Compose, so every command below, smoke.sh included, uses the target tag.
export TAG="$target"

# The tag after the last colon of the running api image; a registry with a port has an earlier colon.
api_container="$(docker compose ps -q api)"
running="none"
if [ -n "$api_container" ]; then
  image="$(docker inspect --format '{{.Config.Image}}' "$api_container")"
  running="${image##*:}"
fi
echo "running tag: $running; deploying: $target"

echo "==> 1/4 pull the images of $target"
docker compose pull api worker

if $rollback; then
  echo "==> 2/4 migrations skipped: a rollback changes the images, never the schema"
else
  echo "==> 2/4 run the migrations from the new worker image"
  # --no-recreate and --no-deps: `compose run` alone recreates a running postgres or redis whose compose.yml
  # entry changed, before the migration has even run. These start them only if they do not exist (first deploy).
  docker compose up -d --wait --no-recreate postgres redis
  docker compose run --rm --no-deps -T worker node packages/db/dist/migrate.js
fi

# The first write to deploy/.env. Deploying the running tag again keeps the old PREVIOUS_TAG, so a rollback survives it.
previous="$(env_value PREVIOUS_TAG)"
if [ "$running" != none ] && [ "$running" != "$target" ]; then previous="$running"; fi
echo "==> 3/4 remember $target as TAG and ${previous:-none} as PREVIOUS_TAG"
env_file="$(mktemp)"
trap 'rm -f "$env_file"' EXIT
{ grep -vE '^(TAG|PREVIOUS_TAG)=' .env || true; echo "TAG=$target"; echo "PREVIOUS_TAG=$previous"; } > "$env_file"
# cat into the file, not mv: .env keeps its owner and permissions.
cat "$env_file" > .env

echo "==> 4/4 restart the stack and check it (smoke.sh)"
./smoke.sh
echo "deployed $target (before: $running). Roll back with: ./deploy.sh --rollback"
