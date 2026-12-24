#!/usr/bin/env bash
# Nightly PostgreSQL backup with 14 days of local retention.
# Cron (root):  15 2 * * *  /opt/gamchy/deploy-backup.sh >> /var/log/gamchy-backup.log 2>&1
# Copy backups OFF the server too (e.g. rclone to object storage): a backup on the same disk is not a backup.
set -euo pipefail
DIR=/var/backups/gamchy
KEEP_DAYS=14
mkdir -p "$DIR"
chmod 700 "$DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
FILE="$DIR/gamchy-$STAMP.dump"
sudo -u postgres pg_dump --format=custom --no-owner gamchy > "$FILE.partial"
mv "$FILE.partial" "$FILE"
chmod 600 "$FILE"
# Prove the dump is readable before trusting it.
pg_restore --list "$FILE" > /dev/null
find "$DIR" -name 'gamchy-*.dump' -mtime +"$KEEP_DAYS" -delete
echo "$(date -u +%FT%TZ) backup ok: $FILE ($(du -h "$FILE" | cut -f1))"
