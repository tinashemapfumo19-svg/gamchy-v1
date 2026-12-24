# Gamchy MVP — Build & Iteration Guide

Open the `gamchy` folder in VS Code and follow the steps below.

## 1. Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 22+ | `node -v` |
| PostgreSQL | 16+ | Docker container `gamchy-pg` on port **5434** (Run Task → *Database: start (Docker)*), or any local server |
| Docker Desktop | latest | Only if you use the container above |
| VS Code | latest | Accept the recommended extensions when prompted |

## 2. First-time setup

```bash
# Docker (what this machine uses; port 5432 is taken by another project, see DECISIONS D-018):
docker run -d --name gamchy-pg --restart unless-stopped -e POSTGRES_USER=gamchy -e POSTGRES_PASSWORD=gamchy_dev_pw \
  -e POSTGRES_DB=gamchy_dev -p 127.0.0.1:5434:5432 -v gamchy-pgdata:/var/lib/postgresql/data postgres:16
docker exec gamchy-pg psql -U gamchy -d gamchy_dev -c "CREATE DATABASE gamchy_test OWNER gamchy;"

# Or, on a native PostgreSQL (psql as superuser):
#   CREATE ROLE gamchy LOGIN PASSWORD 'choose-a-password';
#   CREATE DATABASE gamchy_dev OWNER gamchy;
#   CREATE DATABASE gamchy_test OWNER gamchy;
```

In `backend/`:

```bash
cp .env.example .env
# Edit .env: DATABASE_URL, TEST_DATABASE_URL, TOKEN_HMAC_KEY (32+ chars), ENCRYPTION_KEY (64 hex), SEED_ADMIN_PASSWORD (12+ chars)
# Generate ENCRYPTION_KEY with: openssl rand -hex 32
# Development only: EXPOSE_DEV_PAYOUT_CODES=true shows payout codes in API responses (no WhatsApp needed)
```

Then in VS Code: **Terminal → Run Task → Backend: install**, then **Database: migrate**, then run the **Seed database** launch configuration (F5 menu, or `npm run seed`).

Dashboard and mobile app: see `dashboard/` (`cp .env.example .env && npm install && npm run dev`) and `mobile/README.md`.

## 3. Daily workflow

| Action | VS Code | Terminal |
|---|---|---|
| Start the database | Run Task → *Database: start (Docker)* | `docker start gamchy-pg` |
| Run API with hot reload | Run & Debug → *API (dev, hot reload)* | `cd backend && npm run dev` |
| Type-check | Run Task → *Backend: type-check* | `npx tsc --noEmit -p tsconfig.json` |
| Run all tests | Run Task → *Backend: test* | `npm test` |
| Apply new migrations | Run Task → *Database: migrate* | `npm run migrate` |
| Dashboard | Run Task → *Dashboard: dev* | `cd dashboard && npm run dev` |
| Mobile app | Run Task → *Mobile: start (Expo)* | `cd mobile && npx expo start` |

Smoke test once the API is running on port 3000:

```bash
curl http://localhost:3000/api/health
curl -X POST http://localhost:3000/api/auth/login -H 'content-type: application/json' \
  -d '{"username":"admin","password":"<SEED_ADMIN_PASSWORD>"}'
```

Full flow against a running API (create → collect → payout): `ADMIN_PASSWORD=... ./scripts/smoke-test.sh`

Test database: the suite drops and recreates the `public` schema of the database in `TEST_DATABASE_URL` on each run. Never point it at a real database.

## 4. Repository map

```
backend/migrations/        SQL schema — the source of truth. Add new files as 0003_*.sql; never edit a migration after it has run.
backend/src/config.ts      Environment validation (fails fast on bad config)
backend/src/lib/           crypto.ts (AES-GCM, HMAC, codes), money.ts (decimal.js), validation.ts
backend/src/auth/          catalog.ts (roles/permissions seed), middleware.ts, context.ts (branch scope)
backend/src/config/        fees.ts (pure fee engine), limits.ts, settings.ts, versioning.ts
backend/src/services/      transactions.ts (quote/create/collect/cancel), payouts.ts (codes, verify, payout)
backend/src/ledger/        ledger.ts (balanced journals, branch accounts)
backend/src/realtime/      outbox.ts, relay.ts, hub.ts, ws.ts, events.ts
backend/src/notifications/ provider.ts (Meta, Null), queue.ts, worker.ts
backend/src/routes/        HTTP routes — keep thin: validate, call a service, return
backend/src/db/            pool.ts (withTransaction), migrate.ts, audit.ts, idempotency.ts
backend/src/seed.ts        Idempotent seed. Business defaults are data, not code.
backend/tests/             unit, fee engine, auth, users, config, transactions, payout, realtime, notifications, cash
mobile/                    Expo SDK 58 Android app (see mobile/README.md)
dashboard/                 React + Vite management dashboard
deploy/                    VPS provisioning, systemd, Caddy, backups (see deploy/README.md)
scripts/                   smoke-test.sh
docs/                      DECISIONS.md, ASSUMPTIONS.md, CHECKLIST.md
```

## 5. Conventions

- **Money**: `NUMERIC` in SQL, `Decimal` (from `src/lib/money.ts`) in code, decimal strings in JSON. Never `number` for amounts. Never `parseFloat`.
- **State changes**: wrap in `withTransaction`, write an `audit_logs` row, and (for transactions) a `transaction_events` row in the same transaction. Outbox events last (`enqueueOutbox`).
- **Business rules**: fees, rates, limits and thresholds come from database tables or `system_settings`. Do not hardcode them.
- **Configuration changes**: never update fees, rates or limits in place; close and insert, with a reason (`recordConfigChange`).
- **Migrations**: additive where possible. Each file runs once; the runner records it in `schema_migrations`.
- **Secrets**: only in `.env` (git-ignored) or `/etc/gamchy/api.env` in production. Never in the Android app or dashboard.

## 6. Build steps (in order)

Status as of 2026-12-14: **A–F done and tested; G and H built; I prepared.** What remains needs external accounts (Meta, Expo, VPS); see `docs/CHECKLIST.md`.

Each step should end with passing tests and an updated `docs/CHECKLIST.md`.

### Step A — Finish Phase 1 — ✅
1. `POST /api/auth/change-password` — enforce `must_change_password` on first login.
2. `GET/POST/PATCH /api/users`, `POST /api/users/:id/roles`, `POST /api/users/:id/branches`, `POST /api/users/:id/deactivate`, `POST /api/users/:id/revoke-sessions`. Require `users.manage`. Audit every change.
3. Tests for branch scoping: a user with only `HRE-001` must get 403 on `LSK-001`.

### Step B — Configuration engine (Phase 2) — ✅
1. `src/config/fees.ts`: pure function `selectFeeRule(rules, context)` → chosen rule, using priority, effective dates, route, currency and amount band. Unit-test every branch.
2. `GET/POST/PATCH /api/admin/fees`. Changes never modify existing rows: close the old row (`effective_to`) and insert a new one. Record in `configuration_versions`.
3. ~~Exchange rates~~: removed. Every transfer is in US dollars (D-023).
4. Limits, branches, currencies and routes admin endpoints, same pattern.
5. Test: change the fee, confirm an old transaction's snapshot is unchanged.

### Step C — Transaction engine (Phase 3) — ✅
1. `POST /api/customers` (encrypt ID with `encryptField`, index with `identifierIndex`).
2. `POST /api/transactions`: server calculates fee and payout from the current rule and rate, stores full snapshots, generates reference `GAM-YYYYMMDD-NNNN`, status `AWAITING_PAYMENT`. Requires `Idempotency-Key` header.
3. `POST /api/transactions/:id/collect` — **single DB transaction**: insert `transaction_payments`, insert `cash_movements` (IN), insert `ledger_transactions` + balanced `ledger_entries`, set status `FUNDED` and payout `READY`, insert `transaction_events`, insert `outbox_events`, insert `audit_logs`. Lock the row with `SELECT ... FOR UPDATE` to prevent duplicate collection.
4. Ledger posting helper that rejects any unbalanced journal per currency.
5. Tests: the six directions; duplicate collect returns the original result; amounts in the ledger balance.

### Step D — Payout and verification (Phase 3 + 5, no WhatsApp yet) — ✅
1. `POST /api/transactions/:id/payout-code` issues a code (HMAC-stored, snapshot config, supersedes any previous live code).
2. `POST /api/transactions/:id/verify-payout-code` with attempt counting and lockout. Verification alone never marks the transaction paid.
3. `POST /api/transactions/:id/payout`: requires a valid, unused code. Uses `SELECT ... FOR UPDATE` and the unique index on `transaction_payouts` to block duplicates. Writes the OUT cash movement and ledger entries.
4. Tests: expired code, wrong code, lockout, reused code, concurrent payouts (run two requests in parallel and expect exactly one success).

### Step E — Real-time (Phase 4) — ✅
1. Outbox relay: a worker polls `outbox_events` where `published_at IS NULL`, pushes to subscribers, then sets `published_at`.
2. WebSocket endpoint `/ws` with token auth. Subscribe only to branches the user may access.
3. Client reconnect: `GET /api/events?afterSeq=N` replays missed events.

### Step F — WhatsApp (Phase 5) — ✅ code done · ⛔ live sending needs Meta
1. Provider interface `src/notifications/provider.ts` with a `MetaCloudProvider` and a `NullProvider` for development. The null provider must **not** report delivery.
2. Queue in `notification_logs`, worker with retries and idempotency keys, webhook at `/api/webhooks/whatsapp` verifying the signature.
3. Blocked until Meta credentials and approved templates are available (see `deploy/README.md`, "WhatsApp").

### Step G — Android app (Phase 6) — ✅ app built · ⛔ APK needs an Expo account
1. In `mobile/`: Expo SDK 58 with Expo Router (`src/app/`).
2. Screens: login, dashboard, send, receive cash, incoming transfers (live), payout, history, cash.
3. Build APK: `npx eas-cli@latest login && npx eas-cli@latest build -p android --profile preview`. Requires an Expo account.

### Step H — Dashboard (Phase 7) — ✅
1. `dashboard/` with React + Vite + TypeScript. Overview, transactions, configuration, users, audit pages, all calling the API. No mock data.

### Step I — Deployment (Phase 9) — ✅ files ready · ⛔ needs a VPS and domain
Ubuntu VPS, Node, PostgreSQL, Caddy for HTTPS, `pg_dump` backups on a cron job, environment secrets via a root-only file. Everything is in `deploy/` with a runbook in `deploy/README.md`.

## 7. Before any production use

Read `docs/ASSUMPTIONS.md` and `docs/DECISIONS.md`. The spec (section 15) also requires licensing, KYC/AML and data-protection review in each country. This code is an engineering foundation, not a compliant product.
