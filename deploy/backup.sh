#!/bin/sh
# Copies the database to S3. Runs nightly as root from mapguesser-backup.timer.
set -eu
. /etc/mapguesser-league/backup.env

name="league-$(date -u +%Y-%m-%dT%H%M%SZ).db.gz"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# VACUUM INTO makes a consistent copy while the app keeps running.
sqlite3 /var/lib/mapguesser-league/league.db "VACUUM INTO '$tmp/league.db'"
gzip "$tmp/league.db"

curl --fail --silent --show-error \
  --aws-sigv4 "aws:amz:$BACKUP_REGION:s3" \
  --user "$BACKUP_ACCESS_KEY_ID:$BACKUP_SECRET_ACCESS_KEY" \
  -H "x-amz-content-sha256: UNSIGNED-PAYLOAD" \
  --upload-file "$tmp/league.db.gz" \
  "https://$BACKUP_BUCKET.s3.$BACKUP_REGION.amazonaws.com/$name"
echo "Uploaded $name"
