# Gamchy — Remittance Platform (MVP)

Status: **build steps A–I implemented.** Backend complete with 148 passing tests. Android app and management dashboard built against the real API. Deployment files ready. Still blocked on external accounts: Meta WhatsApp, Expo (APK signing), and a VPS/domain. See `docs/CHECKLIST.md`.

```
gamchy/
├── backend/     Node.js + TypeScript + Express 5 API, PostgreSQL migrations, WebSocket, workers, tests
├── mobile/      Android agent app (Expo SDK 58, Expo Router)
├── dashboard/   Management dashboard (React + Vite + TypeScript)
├── deploy/      Ubuntu VPS: systemd, Caddy (HTTPS), backups, deploy script, runbook
├── scripts/     smoke-test.sh: create → collect → payout against a running API
└── docs/        CHECKLIST, DECISIONS, ASSUMPTIONS
```

## Quick start (development)

Requirements: Node.js 22+, Docker (or a local PostgreSQL 16).

```bash
# 1. Database (port 5434 — see DECISIONS D-018)
docker run -d --name gamchy-pg -e POSTGRES_USER=gamchy -e POSTGRES_PASSWORD=gamchy_dev_pw \
  -e POSTGRES_DB=gamchy_dev -p 127.0.0.1:5434:5432 -v gamchy-pgdata:/var/lib/postgresql/data postgres:16
docker exec gamchy-pg psql -U gamchy -d gamchy_dev -c "CREATE DATABASE gamchy_test OWNER gamchy;"

# 2. API
cd backend
cp .env.example .env   # DATABASE_URL / TEST_DATABASE_URL on port 5434, generate the keys
npm install
npm run seed           # migrations + countries, branches, roles, default 3% fee, admin user
npm run dev            # http://localhost:3000, WebSocket ws://localhost:3000/ws
npm test               # 148 tests; wipes gamchy_test only

# 3. Dashboard          → http://localhost:5173
cd ../dashboard && cp .env.example .env && npm install && npm run dev

# 4. Android app        → Expo (emulator or Expo Go)
cd ../mobile && cp .env.example .env && npm install && npx expo start
```

First sign-in: `admin` with `SEED_ADMIN_PASSWORD`. A password change is enforced. Then create staff users with roles and branches.

## API

All amounts are decimal **strings**. All state changes are audited. Errors look like `{ "error": { "code", "message", "details" } }`.

| Area | Endpoints |
|---|---|
| Health | `GET /api/health` |
| Auth | `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/change-password` |
| Users | `GET/POST /api/users`, `GET/PATCH /api/users/:id`, `POST /api/users/:id/{roles,branches,deactivate,activate,reset-password,revoke-sessions}`, `GET /api/roles` |
| Branches | `GET /api/branches[?mine=true]`, `GET /api/branches/:id` |
| Customers | `POST /api/customers`, `GET /api/customers?phone=…`, `?name=…` (frequent senders first) or `?idType=&idNumber=`, `GET/PATCH /api/customers/:id`, `GET /api/customers/:id/recipients` (saved recipients for repeat transfers) |
| Transfers | `POST /api/transactions/quote`, `POST /api/transactions` (Idempotency-Key), `GET /api/transactions`, `GET /api/transactions/incoming`, `GET /api/transactions/:id`, `POST /api/transactions/:id/{collect,cancel}` |
| Payout | `POST /api/transactions/:id/payout-code` (resend), `POST /api/transactions/:id/verify-payout-code`, `POST /api/transactions/:id/payout` |
| Real-time | `GET /ws` (WebSocket, bearer token), `GET /api/events?afterSeq=N` |
| Cash | `GET /api/cash/position?branchId=`, `GET /api/cash/movements?branchId=`, `POST /api/cash/float` (Idempotency-Key) |
| Reports | `GET /api/reports/{summary,daily,obligations,trial-balance}` |
| Configuration | `/api/admin/{fees,limits,countries,currencies,branches,routes,settings,notification-templates}`, `GET /api/admin/{config-history,audit-logs,notifications}` |
| WhatsApp | `GET/POST /api/webhooks/whatsapp` (verify token / `X-Hub-Signature-256`) |

## Transfer flow

1. **Create** (sending branch cashier): the server picks the fee rule and the rate, checks limits, and stores snapshots. Status `AWAITING_PAYMENT`.
2. **Collect** (same branch): in one DB transaction it records payment, cash IN and a balanced ledger journal, sets `FUNDED` / payout `READY`, and issues a payout code queued to the recipient on WhatsApp. The receiving branch gets a live event.
3. **Payout** (receiving branch officer): the recipient gives the code. Verification counts attempts and locks out after too many. Payout records cash OUT, the ledger journal and the inter-branch obligation, and sets `PAID_OUT`. Exactly one payout is possible.

## Security notes

- Passwords: bcrypt (cost 12), policy enforced. Session tokens: opaque 256-bit, only SHA-256 stored, revocable immediately.
- Identity numbers: AES-256-GCM at rest, keyed HMAC index for lookup, masked in responses and audit rows.
- Payout codes: keyed HMAC only. The copy for WhatsApp delivery is encrypted and erased after sending. Codes are never shown to staff in production.
- Append-only audit log, events, ledger and cash movements (triggers). Ledger balance enforced at COMMIT.
- Money: `NUMERIC` in PostgreSQL, `decimal.js` in code, strings on the wire. No floating point.
- The mobile app and dashboard hold no server secrets, only a user session token.

Before any production use read `docs/ASSUMPTIONS.md` and `docs/DECISIONS.md`. Licensing, KYC/AML and data-protection review are required in each country (spec §15).
