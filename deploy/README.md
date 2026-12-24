# Deploying Gamchy (Phase 9)

Target: one Ubuntu 24.04 VPS (2 vCPU / 4 GB is enough for the MVP) running PostgreSQL, the Node API, and Caddy for HTTPS. The dashboard is served as static files by Caddy. The Android app talks to the API over HTTPS.

```
Internet ──443──▶ Caddy ──▶ api.<domain>   → 127.0.0.1:3000 (Node, systemd: gamchy-api, incl. /ws)
                        └─▶ admin.<domain> → /opt/gamchy/dashboard (static)
                PostgreSQL 16: localhost only.  Backups: /var/backups/gamchy (nightly pg_dump)
```

## Files

| File | Installs to | Purpose |
|---|---|---|
| `setup-ubuntu.sh` | — | One-time: Node 22, PostgreSQL, Caddy, firewall, `gamchy` user, database and role |
| `api.env.example` | `/etc/gamchy/api.env` (root, `600`) | Production secrets and settings. The only place secrets live |
| `gamchy-api.service` | `/etc/systemd/system/` | Runs `node dist/server.js` as `gamchy` with systemd hardening |
| `Caddyfile` | `/etc/caddy/Caddyfile` | Automatic TLS, reverse proxy (WebSockets included), security headers |
| `backup.sh` | cron 02:15 daily | `pg_dump` custom format, verified with `pg_restore --list`, 14-day retention |
| `deploy.sh` | — | Build backend and dashboard, run migrations, restart the service |

## Steps

1. Point DNS `A` records for `api.<domain>` and `admin.<domain>` at the VPS. Replace `gamchy.example` in `Caddyfile`, `api.env.example` (`CORS_ORIGINS`) and `../mobile/eas.json`.
2. Copy the repository to the server, then as root: `./deploy/setup-ubuntu.sh`.
3. Edit `/etc/gamchy/api.env`:
   - `DATABASE_URL` with the password chosen in step 2
   - `TOKEN_HMAC_KEY=$(openssl rand -base64 48)`, `ENCRYPTION_KEY=$(openssl rand -hex 32)`
   - `SEED_ADMIN_PASSWORD` (first deploy only)
4. `DASHBOARD_API_URL=https://api.<domain> ./deploy/deploy.sh`
5. Remove `SEED_ADMIN_PASSWORD` from `/etc/gamchy/api.env`. Sign in at `https://admin.<domain>` as `admin` and change the password (enforced).
6. Check the fee rule and limits, then create staff users with roles and branches.
7. Store `ENCRYPTION_KEY` and `TOKEN_HMAC_KEY` in a password manager **separately from the backups**. Without `ENCRYPTION_KEY`, customer identity numbers in a restored backup cannot be decrypted.

## Backups and restore

- Nightly local dumps are not enough on their own. Copy `/var/backups/gamchy` to off-site storage (for example `rclone` to S3-compatible storage).
- Restore test (do it once before go-live):
  `createdb -O gamchy gamchy_restore && pg_restore --no-owner -d gamchy_restore /var/backups/gamchy/<file>.dump`

## Operations

- Logs: `journalctl -u gamchy-api -f`; Caddy: `/var/log/caddy/api.log`
- Health: `curl https://api.<domain>/api/health`
- Run **one** API instance. The outbox relay pushes events to the WebSocket clients connected to its own process. A second instance would need a shared fan-out (for example PostgreSQL `LISTEN/NOTIFY`) first.
- The API refuses to start with `EXPOSE_DEV_PAYOUT_CODES=true` in production.

## WhatsApp (blocked on Meta)

1. Meta Business verification, a WhatsApp Business phone number, and an approved template matching `RECIPIENT_PAYOUT_READY`.
2. In `/etc/gamchy/api.env`: `WHATSAPP_PROVIDER=meta`, plus phone number id, permanent access token, app secret, and a verify token you choose.
3. In Meta's app settings, set the webhook URL to `https://api.<domain>/api/webhooks/whatsapp` with the same verify token, and subscribe to `messages`.
4. Dashboard → Configuration → Templates: set the provider template name and tick "Approved by Meta".
