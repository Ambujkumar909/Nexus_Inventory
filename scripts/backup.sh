#!/usr/bin/env sh
# Writes a compressed copy of the whole database to backups/, and keeps the newest few.
#
#   scripts/backup.sh                 # from the folder with docker-compose.yml
#   BACKUP_DIR=/mnt/nas BACKUP_KEEP=30 scripts/backup.sh
#
# Run it from cron for a daily copy, for example:
#   15 2 * * *  cd /opt/nexus && scripts/backup.sh >> backups/backup.log 2>&1
# Copy the files off this machine too: a backup on the same disk is lost with it.
set -eu

BACKUP_DIR="${BACKUP_DIR:-backups}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"
COMPOSE="${COMPOSE:-docker compose}"

case "$BACKUP_KEEP" in '' | *[!0-9]*) echo "BACKUP_KEEP must be a number" >&2; exit 2 ;; esac
[ "$BACKUP_KEEP" -ge 1 ] || { echo "BACKUP_KEEP must be at least 1" >&2; exit 2; }

mkdir -p "$BACKUP_DIR"
stamp="$(date -u +%Y%m%d-%H%M%S)"
final="$BACKUP_DIR/nexus-$stamp.dump"
partial="$final.partial"
trap 'rm -f "$partial"' EXIT INT TERM

# pg_dump takes a consistent snapshot while the app keeps running.
# The custom format (-Fc) is compressed and lets restore.sh rebuild everything.
$COMPOSE exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges' > "$partial"

# A dump that pg_restore can't list is not a backup.
$COMPOSE exec -T db pg_restore --list < "$partial" > /dev/null

mv "$partial" "$final"
trap - EXIT INT TERM
echo "Backup written: $final ($(wc -c < "$final" | tr -d ' ') bytes)"

# Keep the newest $BACKUP_KEEP backups. Names sort by time.
ls -1 "$BACKUP_DIR"/nexus-*.dump 2>/dev/null | sort -r | tail -n +"$((BACKUP_KEEP + 1))" | while read -r old; do
  rm -f -- "$old"
  echo "Removed old backup: $old"
done
