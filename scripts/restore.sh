#!/usr/bin/env sh
# Replaces the database with a backup made by backup.sh.
#
#   scripts/restore.sh backups/nexus-20261214-021500.dump --yes
#
# Everything in the current database is replaced, so a fresh backup of it is
# taken first (backups/before-restore-*.dump). The API is stopped while the
# restore runs, which signs everyone out, and started again after.
set -eu

COMPOSE="${COMPOSE:-docker compose}"
file="${1:-}"
confirm="${2:-}"

if [ -z "$file" ] || [ ! -f "$file" ]; then
  echo "Usage: scripts/restore.sh <backup file> --yes" >&2
  exit 2
fi
if [ "$confirm" != "--yes" ]; then
  echo "This replaces every unit, request and account with what is in $file." >&2
  echo "Run again with --yes at the end to go ahead." >&2
  exit 2
fi

# Check the file before touching anything.
$COMPOSE exec -T db pg_restore --list < "$file" > /dev/null || { echo "$file is not a readable backup" >&2; exit 1; }

mkdir -p backups
safety="backups/before-restore-$(date -u +%Y%m%d-%H%M%S).dump"
$COMPOSE exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges' > "$safety"
echo "Current database saved to $safety"

$COMPOSE stop api
# Start the API again whatever happens below, so a failed restore doesn't leave the app down.
trap '$COMPOSE start api >/dev/null' EXIT

# Rebuild into a new database, then swap it in, so a failed restore leaves the old one in place.
$COMPOSE exec -T db sh -c '
  set -e
  psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE IF EXISTS nexus_restore" -c "CREATE DATABASE nexus_restore OWNER \"$POSTGRES_USER\""
  pg_restore -U "$POSTGRES_USER" -d nexus_restore --no-owner --no-privileges --exit-on-error
  psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
    -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '"'"'$POSTGRES_DB'"'"' AND pid <> pg_backend_pid()" \
    -c "DROP DATABASE \"$POSTGRES_DB\"" \
    -c "ALTER DATABASE nexus_restore RENAME TO \"$POSTGRES_DB\""
' < "$file"

# A backup carries no rights: give the API's role its rights again.
$COMPOSE run --rm -T migrate

echo "Restored from $file. Starting the API."
