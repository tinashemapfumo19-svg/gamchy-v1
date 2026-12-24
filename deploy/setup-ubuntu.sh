#!/usr/bin/env bash
# One-time provisioning of an Ubuntu 24.04 VPS for Gamchy. Run as root. Review before running.
# Afterwards: fill /etc/gamchy/api.env, then run deploy.sh.
set -euo pipefail

apt-get update
apt-get install -y curl ca-certificates gnupg ufw postgresql postgresql-contrib debian-keyring debian-archive-keyring apt-transport-https

# Node.js 22 LTS (NodeSource)
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs

# Caddy (official repository)
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt-get update && apt-get install -y caddy

# Firewall: SSH and HTTPS only. PostgreSQL stays on localhost.
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

# Service user and directories
id gamchy >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/gamchy --shell /usr/sbin/nologin gamchy
mkdir -p /opt/gamchy /etc/gamchy /var/backups/gamchy
chmod 700 /etc/gamchy /var/backups/gamchy

# Database and role (password prompted, never echoed)
read -rsp "Choose the database password for role gamchy: " DBPW; echo
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname = 'gamchy'" | grep -q 1; then
  # Passed as a psql variable (:'pw' quotes it safely), never spliced into SQL text.
  # psql only interpolates variables in scripts read from stdin, not in -c strings.
  echo "CREATE ROLE gamchy LOGIN PASSWORD :'pw';" | sudo -u postgres psql -v ON_ERROR_STOP=1 -v pw="$DBPW"
fi
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname = 'gamchy'" | grep -q 1 || sudo -u postgres createdb -O gamchy gamchy
unset DBPW

[ -f /etc/gamchy/api.env ] || { cp "$(dirname "$0")/api.env.example" /etc/gamchy/api.env; }
chown root:root /etc/gamchy/api.env && chmod 600 /etc/gamchy/api.env

echo "Provisioned. Next: edit /etc/gamchy/api.env, set DNS for the API and admin hosts, then run deploy.sh."
