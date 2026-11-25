#!/bin/sh
# Обновление на сервере: ./deploy/deploy.sh [ssh-host]   (по умолчанию kidwatch-test)
set -e
HOST=${1:-kidwatch-test}
cd "$(dirname "$0")/.."
rsync -az --delete --exclude node_modules --exclude .env --exclude certs --exclude .playwright-mcp --exclude .git ./ "$HOST":/opt/max-fish/
ssh "$HOST" 'cd /opt/max-fish && npm ci --omit=dev --no-audit --no-fund >/dev/null && chown -R fish:fish /opt/max-fish && systemctl restart fish && sleep 2 && systemctl is-active fish && curl -s 127.0.0.1:$(grep ^PORT= .env | cut -d= -f2)/health'
