# Technical decisions

## D-001 — Backend stack: Express + TypeScript, modular monolith

Express 5 with TypeScript, one deployable process, modules separated by folder (auth, config, transactions, ledger, notifications, realtime). Matches the specification's "modular monolith" requirement.

## D-002 — Prisma replaced by node-postgres with hand-written SQL migrations (DEVIATION)

The specification names Prisma ORM. Prisma's CLI downloads its engine binaries from `binaries.prisma.sh`. In this environment that host is blocked by the network egress policy (HTTP 403), so `prisma validate`, `generate` and `migrate` cannot run. Options considered:

- Stub the engine binaries to bypass the download. **Rejected:** it works around a deliberate network policy and produces an untested build.

- Use the `pg` driver with explicit SQL and a migration runner. **Chosen.** Migrations live in `backend/migrations/*.sql`, are applied in name order and recorded in `schema_migrations`.

**Action required:** Either allow `binaries.prisma.sh` in the network capabilities, or accept `pg` + SQL as the permanent approach. Both are valid. The SQL approach gives explicit control over triggers, partial unique indexes and `NUMERIC` precision, which the ledger and payout rules depend on.

## D-003 — Money

`NUMERIC(20,6)` in PostgreSQL, returned as strings by `pg`, computed with `decimal.js` (precision 40, half-up rounding). Rounding to currency decimal places happens at the point of calculation, from currency configuration.

## D-004 — Append-only enforcement

Triggers on `audit_logs`, `transaction_events`, `ledger_entries`, `ledger_transactions`, `cash_movements` and `configuration_versions` reject UPDATE and DELETE. Triggers also forbid DELETE on `transactions`, `transaction_payments` and `transaction_payouts`.

## D-005 — Authentication

Opaque bearer tokens, stored hashed, with server-side revocation. Chosen over JWT so that logout and "revoke sessions" (spec §4.7) take effect immediately.

## D-006 — Permissions as data

Roles and permissions are rows in the database, seeded from `src/auth/catalog.ts`. Administrators will change grants through the configuration module (not yet built). Branch scope is a separate check: a user needs `branches.all` or an explicit `user_branches` row.

## D-007 — Configuration snapshots

Fee rules, exchange rates and limits are versioned rows with effective dates. Each transaction stores full snapshots of the rule it was created under (`fee_snapshot`, `rate_snapshot`, `limit_snapshot`). Historical transactions are never recalculated.

## D-008 — Payout code lifecycle

Codes are generated with `crypto.randomInt`, stored as keyed HMAC, and bound to their transaction and to a config snapshot. A partial unique index allows at most one live code per transaction. Resend supersedes the previous code (`superseded_by_id`).

## D-009 — Real-time

Transactional outbox (`outbox_events`) written in the same database transaction as the state change, relayed to WebSocket subscribers after commit. Clients recover missed events from `outbox_events` using its `seq` (`GET /api/events?afterSeq=N`, or `afterSeq` on the socket). Outbox inserts take a transaction-scoped advisory lock, so `seq` order equals commit order and a replay cannot skip an event that committed late. Delivery is at-least-once; clients de-duplicate by `seq`. Single API instance (see D-016).

## D-010 — Fee rule selection

Among matching rules: lowest `priority` number wins, then the most specific rule (count of route, countries, currency, category and band criteria), then the most recently effective rule, then the lowest id. If no rule matches, the transfer is refused (`NO_FEE_RULE`). No default fee is ever assumed in code. Amount bands are inclusive at both ends, and `effective_to` is exclusive.

## D-011 — Versioned configuration

Fees, rates and limits are never updated in place. A change sets `effective_to` on the current row (or deactivates it if it had not started yet) and inserts a new row. Every change needs a reason and writes `configuration_versions` and `audit_logs` in the same transaction.

## D-012 — Ledger model

Accounts are created per (kind, branch, currency): CASH, COMMISSION, TRANSFERS_PAYABLE, INTERBRANCH_PAYABLE, INTERBRANCH_RECEIVABLE, OPENING_FLOAT.

- Collect (send currency, sending branch): DR cash total / CR transfers payable send amount / CR commission.

- Payout: (payout currency, paying branch) DR due-from-branches / CR cash; and (send currency, sending branch) DR transfers payable / CR due-to-branches.

Each journal balances per currency. A deferred constraint trigger re-checks the balance at COMMIT, and another trigger rejects an entry whose currency differs from its account. A `branch_obligations` row records what the collecting branch owes the paying branch, in the send currency. Note: in the 0001 schema, `debtor_branch_id` is documented as "paid out; owed reimbursement" and `creditor_branch_id` as "collected cash; owes it". The code follows those comments, and the API presents them as `owedToBranch` and `owedByBranch` to avoid confusion.

## D-013 — Status after collection

Following the build guide, collection sets `status = FUNDED` and `payout_status = READY`. The `READY_FOR_PAYOUT` enum value is not used. Payout requires FUNDED + READY.

## D-014 — Idempotency

Transaction creation and cash float require an `Idempotency-Key`. The key row is inserted in the same DB transaction as the work, so concurrent duplicates block, then replay the stored response. A failed request rolls the key back, and reusing a key with a different body is refused (422). Collection and payout are idempotent by state under a `SELECT … FOR UPDATE` row lock.

## D-015 — Payout code delivery without exposing the code

The plaintext code is never stored. It is HMAC-hashed for verification and, separately, AES-GCM-encrypted in `notification_logs.secret_enc` for the sender worker. The worker erases the encrypted copy once the outcome is final. Staff never see the code in production. `EXPOSE_DEV_PAYOUT_CODES=true` returns it in API responses for development only, and the config refuses that setting when `NODE_ENV=production`.

## D-016 — Single API instance

The outbox relay publishes to WebSocket clients connected to its own process. This is correct for one instance, which is the MVP deployment. Horizontal scaling needs a shared fan-out first (for example PostgreSQL `LISTEN/NOTIFY` or Redis).

## D-017 — Sender must be a registered customer

Creating a transfer requires `senderCustomerId`, which supports KYC: the sender's encrypted identity document is copied onto the transaction. The recipient can be given inline (name + E.164 phone); the recipient country is the receiving branch's country.

## D-018 — Local development database on port 5434

On the development machine, port 5432 was already used by another project's container. The Gamchy database runs in Docker as `gamchy-pg` on `127.0.0.1:5434` (VS Code task "Database: start (Docker)"). Tests read `TEST_DATABASE_URL` from `backend/.env`.

## D-019 — Dates

References and daily limits use the **UTC** day. Branch-local days (Africa/Harare, Lusaka, Dar es Salaam are UTC+2/+3) would need the branch timezone; see ASSUMPTIONS A-11.

## D-020 — One sign-in page for every user, routed by role

Both apps show the same sign-in page. The server decides where each account belongs (`src/auth/workspaces.ts`) and returns `home` and `workspaces` with the profile, so the two apps never disagree:

- Counter staff (create, collect or pay out) tied to branches start in the **agent app**.
- Administrators (global scope), branch managers and other management roles start in the **dashboard**.

When someone signs in to the app that is not their home, it asks the API for a **hand-off code** (`POST /api/auth/handoff`) and opens the other app with `?handoff=…`; that app redeems it (`POST /api/auth/handoff/redeem`) for a session of its own. The code is random (256-bit), stored only as a SHA-256 hash, valid for 60 seconds, single-use, refused if the issuing session has ended or the user is inactive, refused while a password change is pending, rate-limited like sign-in, and audited (`auth.handoff_issued`, `auth.handoff_redeemed`). The receiving app removes it from the address bar at once. Bearer tokens never appear in a URL.

The first-time password change is step 2 of the same sign-in page (the temporary password typed in step 1 is kept in memory only, so it is not asked for twice). Voluntary changes stay under Home › Account.

Configuration: `EXPO_PUBLIC_DASHBOARD_URL` (agent app → dashboard) and `VITE_AGENT_APP_URL` (dashboard → agent web build; leave empty when agents only use phones — counter staff then see "continue in the branch app").

## D-021 — Apple-inspired design system

The UI follows Apple's Human Interface Guidelines: iOS text styles (San Francisco on iOS; Inter, the closest open typeface, on Android and the web), system colours (`#007AFF` tint, grouped `#F2F2F7` background, green/orange/red status colours), inset grouped lists with hairline separators, filled and tinted buttons, segmented controls, tinted status capsules with sentence-case labels ("Awaiting cash", "Ready for payout", "Paid out"), Ionicons in the agent app and Lucide in the dashboard (both close to SF Symbols). Tokens live in `mobile/src/components/theme.ts` and `dashboard/src/index.css`. Confirmations use an action sheet component rather than `Alert`, which does nothing in the web build.

## D-022 — Brand colours and logo

The Gamchy logo (black "G" with a gold banknote) sets the palette in both apps, on top of the Apple-style layout from D-021.

- **Ink black `#111111`** for primary buttons, the selected tab, avatars and badges.
- **Logo gold `#E0B036`** (highlight `#F5D07E`) for accents: icon tiles carry a black glyph on gold.
- **Deep gold `#8A6410`** wherever gold must be read as text, such as links, focus rings and the "Ready for payout" status. Logo gold on white is too faint for text; deep gold gives 5:1 contrast.
- Green, orange and red stay for status meaning only.
- The logo artwork was extracted from the supplied PDF.
  - Mobile app: icons and favicon are in `mobile/assets`; logo images for screens are in `mobile/assets/brand`.
  - Dashboard: favicon and touch icon are in `dashboard/public`; logo images are in `dashboard/src/assets`.

## D-023 — US dollars only, no exchange rates

The business confirmed that recipients are paid in US dollars. Every branch, in every country, therefore collects and pays out in US dollars, and a transfer never converts between currencies.

- The operating currency is the `transfers.currency` setting (`"USD"`), not a constant in code.
- **Transfers:** the recipient receives exactly the amount sent. The commission is added on top and paid by the sender.
- **Refusals:**
  - A transfer is refused with `BRANCH_CURRENCY_MISMATCH` if either branch works in another currency.
  - Creating a branch in another currency is refused. New branches default to US dollars.
  - The database constraint `transactions_single_currency` refuses any new transfer whose send and payout currencies differ.
- **Exchange rates removed:**
  - The `/api/admin/exchange-rates` endpoints and the dashboard's Exchange rates tab are gone.
  - The app no longer shows a rate.
- **Existing data:** migration 0004 moved the existing branches to US dollars.
- **History kept:**
  - The constraint is `NOT VALID`, so transfers that converted currencies before this change stay as recorded.
  - The `exchange_rates` table and each transaction's rate snapshot are kept, read-only.
  - The app and dashboard show a rate only for such an older transfer.
- **If this changes:** going back to local-currency payouts would mean bringing back a rate source and the conversion step in `quoteTransfer`.

## D-024 — Saved recipients for repeat transfers

Cashiers asked for recipients to be saved the way senders are, so repeat transfers are quick.

- **Every recipient is kept as a customer.** On each new transfer the server matches the recipient by phone number and the receiving branch's country.
  - A returning recipient is linked to their existing record.
  - A new recipient gets a record (name, phone, country) with no WhatsApp marketing consent, audited as `customer.created` with `source: recipient`.
  - An existing customer's stored name is never overwritten. The transfer records the name typed for it.
- **Returning recipients are recognised before the limit check,** so per-recipient limits apply to them.
- **`GET /api/customers/:id/recipients`** (`customers.read`) lists the people a sender has paid, most recent first, at most 10.
  - There is one entry per phone and country, with the name and destination branch of the latest transfer and the number of transfers.
  - Cancelled transfers are left out.
- **In the app,** once a sender is found, a "Send again" list shows those recipients. Tapping one fills in the recipient's name, WhatsApp number and destination branch, and everything stays editable.
- **Older transfers:** transfers made before this change have no link to a recipient record but still appear in the list.

## D-025 — Finding a sender by name

Cashiers asked to find regular senders by name, not only by mobile number.

- **Search:** `GET /api/customers?name=…` (`customers.read`) needs at least 2 letters. Every word typed must appear in the name, in any order, ignoring case.
  - `%` and `_` count as ordinary characters, not wildcards.
  - At most 10 results are returned.
- **Ranking:** the people who have sent the most transfers come first, then the most recent senders, then alphabetical order. Each result shows how many transfers they have sent and when they last sent.
- **Exact lookups stay as they were:** phone number, or ID type and number.
- **In the app,** the sender box accepts either a name or a mobile number.
  - **Number:** anything made only of digits, spaces, dashes and a leading `+` is treated as a number. It keeps the exact lookup and the option to register a new customer.
  - **Name:** a name shows a list of matches, each with its number and transfer count. The cashier is asked to check the number with the customer before continuing. New customers are still registered by mobile number.
- **Privacy:** a name search shows up to 10 customers' numbers to staff who already have `customers.read`. This is broader than an exact lookup, so it is limited to 10 results and needs at least 2 letters.
- **Performance:** a name search scans the customers table. If the customer base grows large, add a `pg_trgm` index on `customers.full_name`.

## D-026 — Dashboard redesigned around tasks

Administrators found the dashboard hard to read and use: raw codes (`PAYOUT_CODE_ISSUED`, `0.03 = 3%`), long inline forms, browser `prompt()` boxes for reasons, and one "Configuration" page with eight tabs.

- **Navigation by job, not by table.** The sidebar has three groups:
  - **Money:** Overview, Transactions.
  - **Manage:** Staff, Branches (with routes), Fees & limits, WhatsApp, Settings.
  - **Oversight:** Activity log.
  - Each page still appears only with the permission it needs.
- **Addresses for every page.** Pages use hash URLs (`#/transactions/<id>`, `#/staff/<id>`, `#/transactions/status/FUNDED`), so the back button works and a link can be shared.
- **Plain English everywhere.** Statuses, timeline events, roles, countries, settings and activity entries have readable labels. Fees are entered as a percentage (3 for 3%) and converted exactly (`shiftDecimal`, no floating point). Each fee shows a worked example ("Sending USD 100.00 costs…").
- **Details in a side drawer, changes in a dialog.**
  - Clicking a transfer or staff member opens a drawer on the right; the list stays in place.
  - Every change opens a dialog. Changes that are audited ask "Why are you making this change?" in the same dialog; the reason is required and stored, as before.
- **Overview.** It has five figures (money sent, commission, waiting for cash, ready to collect, paid out), and the two status figures open the filtered transaction list. A daily bar chart (one series, hover for exact numbers, table view) sits below them, then lists of unpaid transfers and branch settlements.
- **One crashing page no longer blanks the dashboard:** each page is wrapped in an error boundary with a "Try again" button.
- **No API changes.** The redesign uses the existing endpoints.
