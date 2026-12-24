#!/usr/bin/env bash
# Build and (re)deploy from a checkout of the repository on the VPS. Run as root from the repo root:
#   ./deploy/deploy.sh
set -euo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)

# Backend
rsync -a --delete --exclude node_modules --exclude .env "$REPO/backend/" /opt/gamchy/backend/
chown -R gamchy:gamchy /opt/gamchy/backend
cd /opt/gamchy/backend
sudo -u gamchy npm ci
sudo -u gamchy npm run build
sudo -u gamchy npm prune --omit=dev
# Migrations run with the production secrets file.
set -a; . /etc/gamchy/api.env; set +a
sudo -E -u gamchy node dist/db/migrate-cli.js
if [ -n "${SEED_ADMIN_PASSWORD:-}" ]; then
  sudo -E -u gamchy node dist/seed.js
  echo "Seeded. Now REMOVE SEED_ADMIN_PASSWORD from /etc/gamchy/api.env."
fi

# Dashboard (static files). VITE_API_URL is public by design.
cd "$REPO/dashboard"
npm ci
VITE_API_URL="${DASHBOARD_API_URL:-https://api.gamchy.example}" npm run build
rsync -a --delete dist/ /opt/gamchy/dashboard/

install -m 644 "$REPO/deploy/gamchy-api.service" /etc/systemd/system/gamchy-api.service
install -m 644 "$REPO/deploy/Caddyfile" /etc/caddy/Caddyfile
install -m 755 "$REPO/deploy/backup.sh" /opt/gamchy/deploy-backup.sh
( crontab -l 2>/dev/null | grep -v deploy-backup.sh; echo "15 2 * * * /opt/gamchy/deploy-backup.sh >> /var/log/gamchy-backup.log 2>&1" ) | crontab -

systemctl daemon-reload
systemctl enable --now gamchy-api
systemctl restart gamchy-api
systemctl reload caddy
sleep 2
curl -fsS http://127.0.0.1:3000/api/health && echo " — deployed"
