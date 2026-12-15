#!/usr/bin/env sh
# Starts a local demo of Nexus Inventory with sample data for a made-up company,
# and a mail catcher so the emailed sign-in and reset links can be opened live.
#
#   scripts/demo.sh            # start (first run builds, then adds the demo data)
#   scripts/demo.sh --reset    # wipe the demo database and add the demo data again
#   scripts/demo.sh backup     # take a backup of the demo database into backups/
#   scripts/demo.sh stop       # stop the demo (keeps its data)
#
# The demo runs as its own Compose project (nexus-demo) with its own database, so
# it never touches a real Nexus stack on the same machine. Nothing is emailed out:
# every email lands in the mail catcher at http://localhost:8025.
set -eu
cd "$(dirname "$0")/.."

export COMPOSE_PROJECT_NAME=nexus-demo
COMPOSE="docker compose -f docker-compose.yml -f docker-compose.e2e.yml"

random() { od -An -N16 -tx1 /dev/urandom | tr -d ' \n'; }

if [ ! -f .env ]; then
  sed -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(random)/" \
      -e "s/^APP_DB_PASSWORD=.*/APP_DB_PASSWORD=$(random)/" \
      -e "s/^COOKIE_SECURE=.*/COOKIE_SECURE=false/" \
      .env.example > .env
  echo "Made .env with new random database passwords."
fi
port="$(sed -n 's/^WEB_PORT=//p' .env)"
port="${port:-8080}"

case "${1:-start}" in
  stop)
    $COMPOSE stop
    exit 0
    ;;
  backup)
    COMPOSE="$COMPOSE" scripts/backup.sh
    exit 0
    ;;
  --reset)
    $COMPOSE down -v --remove-orphans
    ;;
  start) ;;
  *)
    echo "Usage: scripts/demo.sh [--reset | backup | stop]" >&2
    exit 2
    ;;
esac

$COMPOSE up -d --build --wait

set +e
$COMPOSE run --rm -T api node dist/cli/seed-demo.js
status=$?
set -e
if [ "$status" -eq 3 ]; then
  echo "The demo data is already there. Use scripts/demo.sh --reset to start it over."
elif [ "$status" -ne 0 ]; then
  exit "$status"
fi

echo ""
echo "App:          http://localhost:$port"
echo "Mail catcher: http://localhost:8025  (every email the app sends lands here)"
