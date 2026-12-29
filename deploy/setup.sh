#!/bin/sh
# One-time server setup. Run on the server as root; safe to run again.
set -eu

apt-get update
apt-get install -y --no-install-recommends caddy sqlite3 curl ca-certificates unattended-upgrades

mkdir -p /opt/mapguesser-league
install -d -m 700 /etc/mapguesser-league

if [ ! -f /etc/mapguesser-league/env ]; then
  install -m 600 /dev/null /etc/mapguesser-league/env
  cat > /etc/mapguesser-league/env <<'ENV'
BASE_URL=https://map-league.klaproosnet.nl
MAPS_API_KEY=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
ALLOWED_EMAILS=
ENV
fi

if [ ! -f /etc/mapguesser-league/backup.env ]; then
  install -m 600 /dev/null /etc/mapguesser-league/backup.env
  cat > /etc/mapguesser-league/backup.env <<'ENV'
BACKUP_REGION=eu-central-1
BACKUP_BUCKET=mapguesser-league-backups-25c7ecdb
BACKUP_ACCESS_KEY_ID=
BACKUP_SECRET_ACCESS_KEY=
ENV
fi

install -m 644 /tmp/mapguesser-deploy/Caddyfile /etc/caddy/Caddyfile
install -m 755 /tmp/mapguesser-deploy/backup.sh /opt/mapguesser-league/backup.sh
install -m 644 /tmp/mapguesser-deploy/mapguesser-league.service \
  /tmp/mapguesser-deploy/mapguesser-backup.service \
  /tmp/mapguesser-deploy/mapguesser-backup.timer /etc/systemd/system/

systemctl daemon-reload
systemctl reload-or-restart caddy
systemctl enable mapguesser-league mapguesser-backup.timer
systemctl start mapguesser-backup.timer
echo "Setup done. Fill in /etc/mapguesser-league/env and backup.env with: sudoedit <file>"
