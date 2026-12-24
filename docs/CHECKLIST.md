# Implementation checklist

Status key: ✅ done · 🟡 partly done · ⬜ not started · ⛔ blocked on an external dependency

Last updated 2026-12-14. Backend: 148 tests passing (`cd backend && npm test`) against PostgreSQL 16.

## Phase 1 — Foundation (Step A)
- ✅ Project structure (`backend/`, `mobile/`, `dashboard/`, `deploy/`, `docs/`)
- ✅ PostgreSQL schema: `0001_init.sql` (42 tables) + `0002_engine.sql` (reference counters, ledger balance and currency triggers, notification secret slot)
- ✅ Migration runner (`pg` + SQL; DECISIONS D-002)
- ✅ Authentication: login, logout, me, lockout, hashed sessions, **change-password**, first-login enforcement (`PASSWORD_CHANGE_REQUIRED`)
- ✅ Roles and permissions, user management: `GET/POST/PATCH /api/users`, roles, branches, deactivate/activate, reset-password, revoke-sessions, all audited
- ✅ Branch scoping, tested: a user with only HRE-001 gets 403 on LSK-001
- ⬜ Forgot-password (self-service). An administrator can reset a password instead (`/api/users/:id/reset-password`)

## Phase 2 — Configuration engine (Step B)
- ✅ Fee engine `selectFeeRule` / `calculateCommission` (percentage, fixed, min/max commission, route, countries, currency, amount band, customer category, priority, effective dates), with unit tests for every branch
- ✅ Fees and limits are versioned: changes close the old row and insert a new one
- ✅ Admin endpoints: fees, limits, countries, currencies, branches, routes, system settings, WhatsApp templates
- ✅ Every change requires a reason and writes `configuration_versions` + `audit_logs`; `GET /api/admin/config-history`, `GET /api/admin/audit-logs`
- ✅ Test: changing the fee leaves an existing transaction's snapshot unchanged

## Phase 3 — Transaction and financial engine (Step C)
- ✅ Customer registration; identity numbers AES-GCM encrypted, keyed-HMAC index (separator/case-insensitive), masked in every response and audit row
- ✅ Quote and create on the server: fee and limit snapshots, US dollars only (D-023), reference `GAM-YYYYMMDD-NNNN`, `Idempotency-Key` required (concurrent duplicates create one transfer)
- ✅ Cash collection in one DB transaction: payment, cash movement, balanced ledger journal, FUNDED / payout READY, event, outbox, audit, payout code + WhatsApp queue; duplicate collect returns the original result
- ✅ Double-entry ledger: per-currency balance check in code and a deferred constraint trigger at COMMIT; entry currency must match the account
- ✅ Inter-branch obligations created at payout; `GET /api/reports/obligations`
- ✅ Limits: per-transfer min/max and daily send/receive by GLOBAL, CURRENCY, COUNTRY, BRANCH, EMPLOYEE, CUSTOMER
- ✅ Tests: all six directions end to end, ledger balances, idempotency, races
- ⬜ Settlement of obligations (`branch_settlements`) and refunds of funded transfers. Only unfunded transfers can be cancelled.

## Phase 4 — Real-time (Step E)
- ✅ Outbox relay (`FOR UPDATE SKIP LOCKED`, sets `published_at`); outbox writes are serialised so `seq` follows commit order
- ✅ WebSocket `/ws`: token authentication at upgrade, branch-scoped topics, session re-checked every minute
- ✅ Replay: `GET /api/events?afterSeq=N` and `subscribe { afterSeq }` on the socket, without duplicates
- 🟡 Single API instance only. Running more would need shared fan-out (e.g. `LISTEN/NOTIFY`)

## Phase 5 — WhatsApp and payout codes (Steps D, F)
- ✅ Payout codes: issue, HMAC-stored, settings snapshotted, supersede on resend, resend limit, expiry, attempt counting, lockout (which a resend cannot bypass)
- ✅ Verification never marks a transfer paid. Payout requires a valid unused code, row lock, unique payout row; 5 concurrent payouts → exactly 1 success
- ✅ Provider interface: `MetaCloudProvider` (tested with a mocked HTTP layer), `NullProvider` (never reports delivery)
- ✅ Queue in `notification_logs`: retries with exponential backoff, recovery of stale claims, code stored encrypted and erased once final
- ✅ Webhook `/api/webhooks/whatsapp`: handshake, `X-Hub-Signature-256` verification, de-duplication, forward-only statuses
- ⛔ Real sending: needs Meta Business verification, credentials and an approved template (see `deploy/README.md`)

## Phase 6 — Android app (Step G)
- ✅ Expo SDK 58 + Expo Router app in `mobile/`: login, change password, dashboard, send, receive cash, incoming (live), payout, history, transaction detail, cash
- ✅ Type-check clean; Android JS bundle exports successfully (`npx expo export --platform android`)
- ✅ `eas.json` with an APK `preview` profile
- ⛔ Signed APK: needs an Expo account (`npx eas-cli build -p android --profile preview`)
- ✅ Runs in the browser preview (`npx expo start --web`); screens checked with headless-Chrome screenshots
- ✅ Apple-inspired redesign (D-021): large titles, grouped lists, tab icons, action-sheet confirmation
- ⬜ Not yet run on a physical device or emulator (the PC lacked free memory for the emulator)

## Phase 7 — Management dashboard (Step H)
- ✅ React + Vite + TypeScript in `dashboard/`: overview (figures, daily chart + table, unpaid transfers, settlements), transactions (filters, detail drawer, timeline, codes, messages, live refresh), staff, branches & routes, fees & limits, WhatsApp templates & delivery, settings, activity log. Plain-English labels, dialogs with audited reasons, page URLs, error boundary (D-026). All data from the API; no mock data
- ✅ Production build clean
- ✅ Apple/macOS-style redesign (D-021): sidebar with icons, summary tiles, status capsules
- ✅ Screens checked in a browser (headless-Chrome screenshots)
- ✅ Daily sent-volume bar chart on the Overview, with a table view

## Phase 8 — Testing
- ✅ One shared sign-in page routed by role, with single-use hand-off codes between the apps (D-020); both directions tested in a browser
- ✅ Saved recipients: each recipient is kept as a customer; the Send screen offers a sender's past recipients for one-tap repeats (D-024)
- ✅ Find a sender by name as well as by number; regular senders are listed first (D-025)
- ✅ 159 backend tests (including hand-off, role routing, saved recipients and name search): unit (money, crypto, fee engine, ledger, provider) and integration against a real PostgreSQL (auth, users, scoping, configuration, customers, transactions, six directions, collection, payout, codes, concurrency, ledger triggers, real-time, notifications, webhook, cash, reports)
- ✅ Live smoke test against a running server: `scripts/smoke-test.sh`
- ⬜ Mobile and dashboard automated UI tests

## Phase 9 — Deployment (Step I)
- ✅ `deploy/`: Ubuntu provisioning, systemd unit with a root-only secrets file, Caddy HTTPS, nightly verified `pg_dump`, deploy script, runbook
- ⛔ Actual VPS, domain and DNS (external)
- ⬜ Off-site backup copy, monitoring and alerting

## External dependencies still needed
1. Meta WhatsApp Business API credentials and an approved template
2. Expo account for EAS signing and the APK
3. VPS, domain and DNS
4. Business confirmation of items in `docs/ASSUMPTIONS.md`
5. Licensing, KYC/AML and data-protection review in each country (spec §15)
