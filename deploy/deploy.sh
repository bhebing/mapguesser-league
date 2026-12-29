#!/bin/sh
# Builds and deploys to the server. From the repository root:
#   deploy/deploy.sh --setup   one-time server setup (packages, Caddy, services)
#   deploy/deploy.sh           test, build and roll out a new version
set -eu
cd "$(dirname "$0")/.."

SERVER=${DEPLOY_SERVER:-admin@63.178.168.143}
KEY=${DEPLOY_KEY:-$HOME/.ssh/mapguesser}
URL=https://map-league.klaproosnet.nl
ssh="ssh -i $KEY $SERVER"

if [ "${1:-}" = "--setup" ]; then
  $ssh "rm -rf /tmp/mapguesser-deploy && mkdir /tmp/mapguesser-deploy"
  scp -i "$KEY" deploy/Caddyfile deploy/backup.sh deploy/setup.sh deploy/*.service deploy/*.timer \
    "$SERVER:/tmp/mapguesser-deploy/"
  $ssh "sudo sh /tmp/mapguesser-deploy/setup.sh"
  exit
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Commit or stash your changes first, so the server runs a known version." >&2
  exit 1
fi

bun test
bun run build
scp -i "$KEY" dist/mapguesser-league "$SERVER:/tmp/mapguesser-league.new"
$ssh "sudo install -m 755 /tmp/mapguesser-league.new /opt/mapguesser-league/mapguesser-league \
  && rm /tmp/mapguesser-league.new && sudo systemctl restart mapguesser-league"

sleep 2
if ! $ssh "systemctl is-active --quiet mapguesser-league"; then
  $ssh "sudo journalctl -u mapguesser-league -n 30 --no-pager"
  exit 1
fi
echo "Deployed $(git rev-parse --short HEAD); $URL answers $(curl -s -o /dev/null -w '%{http_code}' "$URL/")"
