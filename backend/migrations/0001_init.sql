-- Gamchy — migration 0001: initial schema.
-- Money: NUMERIC only. Never FLOAT/DOUBLE for amounts.
-- Append-only tables (audit_logs, transaction_events, ledger_entries, cash_movements,
-- configuration_versions) are protected by triggers that reject UPDATE and DELETE.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE transaction_status AS ENUM (
  'DRAFT','AWAITING_PAYMENT','FUNDED','READY_FOR_PAYOUT','PAID_OUT',
  'ON_HOLD','FAILED','CANCELLED','REFUND_PENDING','REFUNDED');
CREATE TYPE payment_status AS ENUM ('UNPAID','PARTIALLY_PAID','PAID','REVERSED');
CREATE TYPE payout_status  AS ENUM ('NOT_READY','READY','VERIFICATION_PENDING','PAID','FAILED','REVERSED');
CREATE TYPE party_role     AS ENUM ('SENDER','RECIPIENT');
CREATE TYPE cash_movement_type AS ENUM ('OPENING_BALANCE','COLLECTION','PAYOUT','ADJUSTMENT','TRANSFER','REFUND','SETTLEMENT');
CREATE TYPE cash_direction AS ENUM ('IN','OUT');
CREATE TYPE account_type   AS ENUM ('ASSET','LIABILITY','REVENUE','EXPENSE','EQUITY');
CREATE TYPE entry_side     AS ENUM ('DEBIT','CREDIT');
CREATE TYPE notification_status AS ENUM ('PENDING','QUEUED','SENT','DELIVERED','READ','FAILED');
CREATE TYPE limit_scope    AS ENUM ('CUSTOMER','EMPLOYEE','BRANCH','COUNTRY','CURRENCY','GLOBAL');
CREATE TYPE obligation_status AS ENUM ('OPEN','SETTLED');
CREATE TYPE cash_session_status AS ENUM ('OPEN','CLOSED');

-- ───────────── Organisation ─────────────

CREATE TABLE countries (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        CHAR(2) NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE currencies (
  code           CHAR(3) PRIMARY KEY,
  name           TEXT NOT NULL,
  decimal_places SMALLINT NOT NULL DEFAULT 2 CHECK (decimal_places BETWEEN 0 AND 6),
  display_format TEXT NOT NULL DEFAULT '{code} {amount}',
  active         BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE branches (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code            TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  country_id      UUID NOT NULL REFERENCES countries(id),
  currency_code   CHAR(3) NOT NULL REFERENCES currencies(code),
  timezone        TEXT NOT NULL DEFAULT 'Africa/Harare',
  address         TEXT,
  contact_phone   TEXT,
  operating_hours JSONB,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX branches_country_idx ON branches(country_id);

CREATE TABLE users (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username             TEXT NOT NULL UNIQUE,
  email                TEXT UNIQUE,
  full_name            TEXT NOT NULL,
  password_hash        TEXT NOT NULL,
  active               BOOLEAN NOT NULL DEFAULT TRUE,
  failed_logins        INT NOT NULL DEFAULT 0,
  locked_until         TIMESTAMPTZ,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE roles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key         TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT
);

CREATE TABLE permissions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key         TEXT NOT NULL UNIQUE,
  description TEXT
);

CREATE TABLE role_permissions (
  role_id       UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE user_roles (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE user_branches (
  user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, branch_id)
);

CREATE TABLE auth_sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,   -- SHA-256 of opaque bearer token; raw token never stored
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ,
  ip_address   TEXT,
  user_agent   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions(user_id);

-- ───────────── Customers ─────────────

CREATE TABLE customers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name   TEXT NOT NULL,
  phone       TEXT NOT NULL,              -- E.164
  country_id  UUID NOT NULL REFERENCES countries(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (phone, country_id)
);

CREATE TABLE customer_identifications (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id    UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  id_type        TEXT NOT NULL,
  id_number_enc  TEXT NOT NULL,          -- AES-256-GCM ciphertext
  id_number_hash TEXT NOT NULL,          -- HMAC-SHA256 for exact lookup
  country_code   CHAR(2) NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX customer_ids_hash_idx ON customer_identifications(id_number_hash);

CREATE TABLE notification_preferences (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  channel     TEXT NOT NULL DEFAULT 'WHATSAPP',
  opted_in    BOOLEAN NOT NULL DEFAULT TRUE,
  consent_at  TIMESTAMPTZ,
  language    TEXT NOT NULL DEFAULT 'en',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (customer_id, channel)
);

-- ───────────── Configuration ─────────────

CREATE TABLE transfer_routes (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sending_country_id    UUID NOT NULL REFERENCES countries(id),
  receiving_country_id  UUID NOT NULL REFERENCES countries(id),
  active                BOOLEAN NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (sending_country_id, receiving_country_id),
  CHECK (sending_country_id <> receiving_country_id)
);

CREATE TABLE fee_rules (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                 TEXT NOT NULL,
  route_id             UUID REFERENCES transfer_routes(id),
  sending_country_id   UUID REFERENCES countries(id),
  receiving_country_id UUID REFERENCES countries(id),
  send_currency        CHAR(3) REFERENCES currencies(code),
  customer_category    TEXT,
  min_amount           NUMERIC(20,6),
  max_amount           NUMERIC(20,6),
  percentage           NUMERIC(9,6) CHECK (percentage IS NULL OR (percentage >= 0 AND percentage < 1)),
  fixed_fee            NUMERIC(20,6) CHECK (fixed_fee IS NULL OR fixed_fee >= 0),
  min_commission       NUMERIC(20,6),
  max_commission       NUMERIC(20,6),
  priority             INT NOT NULL DEFAULT 100,
  effective_from       TIMESTAMPTZ NOT NULL,
  effective_to         TIMESTAMPTZ,
  active               BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_id        UUID REFERENCES users(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to > effective_from)
);
CREATE INDEX fee_rules_active_idx ON fee_rules(active, effective_from);

CREATE TABLE exchange_rates (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_currency  CHAR(3) NOT NULL REFERENCES currencies(code),
  to_currency    CHAR(3) NOT NULL REFERENCES currencies(code),
  rate           NUMERIC(20,10) NOT NULL CHECK (rate > 0),
  effective_from TIMESTAMPTZ NOT NULL,
  effective_to   TIMESTAMPTZ,
  reason         TEXT,
  created_by_id  UUID REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_currency <> to_currency)
);
CREATE INDEX exchange_rates_pair_idx ON exchange_rates(from_currency, to_currency, effective_from);

CREATE TABLE transaction_limits (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope               limit_scope NOT NULL,
  scope_ref           TEXT,
  currency            CHAR(3) REFERENCES currencies(code),
  min_amount          NUMERIC(20,6),
  max_amount          NUMERIC(20,6),
  daily_send_limit    NUMERIC(20,6),
  daily_receive_limit NUMERIC(20,6),
  effective_from      TIMESTAMPTZ NOT NULL,
  effective_to        TIMESTAMPTZ,
  active              BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_id       UUID REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX transaction_limits_scope_idx ON transaction_limits(scope, scope_ref);

CREATE TABLE system_settings (
  key            TEXT PRIMARY KEY,           -- e.g. 'verification.codeLength'
  value          JSONB NOT NULL,
  updated_by_id  UUID REFERENCES users(id),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE configuration_versions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type    TEXT NOT NULL,
  entity_id      TEXT NOT NULL,
  previous_value JSONB,
  new_value      JSONB,
  reason         TEXT,
  changed_by_id  UUID REFERENCES users(id),
  changed_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX configuration_versions_entity_idx ON configuration_versions(entity_type, entity_id);

CREATE TABLE approval_rules (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL,
  condition     JSONB NOT NULL,
  required_role TEXT,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ───────────── Transactions ─────────────

CREATE TABLE transactions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference            TEXT NOT NULL UNIQUE,
  status               transaction_status NOT NULL DEFAULT 'AWAITING_PAYMENT',
  payment_status       payment_status NOT NULL DEFAULT 'UNPAID',
  payout_status        payout_status NOT NULL DEFAULT 'NOT_READY',
  sending_branch_id    UUID NOT NULL REFERENCES branches(id),
  receiving_branch_id  UUID NOT NULL REFERENCES branches(id),
  sending_country_id   UUID NOT NULL REFERENCES countries(id),
  receiving_country_id UUID NOT NULL REFERENCES countries(id),
  route_id             UUID REFERENCES transfer_routes(id),
  send_currency        CHAR(3) NOT NULL REFERENCES currencies(code),
  payout_currency      CHAR(3) NOT NULL REFERENCES currencies(code),
  send_amount          NUMERIC(20,6) NOT NULL CHECK (send_amount > 0),
  commission_amount   NUMERIC(20,6) NOT NULL CHECK (commission_amount >= 0),
  total_collect_amount NUMERIC(20,6) NOT NULL CHECK (total_collect_amount >= 0),
  exchange_rate        NUMERIC(20,10) NOT NULL CHECK (exchange_rate > 0),
  exchange_rate_id     UUID REFERENCES exchange_rates(id),
  payout_amount        NUMERIC(20,6) NOT NULL CHECK (payout_amount >= 0),
  fee_rule_id          UUID REFERENCES fee_rules(id),
  fee_snapshot         JSONB NOT NULL,
  rate_snapshot        JSONB NOT NULL,
  limit_snapshot       JSONB,
  created_by_id        UUID NOT NULL REFERENCES users(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  funded_at            TIMESTAMPTZ,
  paid_out_at          TIMESTAMPTZ,
  version              INT NOT NULL DEFAULT 0,
  idempotency_key      TEXT UNIQUE
);
CREATE INDEX transactions_receiving_status_idx ON transactions(receiving_branch_id, status);
CREATE INDEX transactions_sending_created_idx  ON transactions(sending_branch_id, created_at);
CREATE INDEX transactions_status_created_idx   ON transactions(status, created_at);

CREATE TABLE transaction_parties (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  role           party_role NOT NULL,
  customer_id    UUID REFERENCES customers(id),
  full_name      TEXT NOT NULL,
  phone          TEXT NOT NULL,
  country_id     UUID NOT NULL REFERENCES countries(id),
  id_type        TEXT,
  id_number_enc  TEXT,
  UNIQUE (transaction_id, role)
);

CREATE TABLE transaction_events (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            BIGSERIAL UNIQUE,
  transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  type           TEXT NOT NULL,
  payload        JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_id       UUID REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX transaction_events_tx_seq_idx ON transaction_events(transaction_id, seq);

CREATE TABLE transaction_payments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id   UUID NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  branch_id        UUID NOT NULL REFERENCES branches(id),
  amount           NUMERIC(20,6) NOT NULL CHECK (amount > 0),
  currency         CHAR(3) NOT NULL REFERENCES currencies(code),
  cash_movement_id UUID UNIQUE,
  recorded_by_id   UUID NOT NULL REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX transaction_payments_one_per_tx ON transaction_payments(transaction_id);

CREATE TABLE transaction_payouts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id   UUID NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT, -- duplicate payout blocked
  branch_id        UUID NOT NULL REFERENCES branches(id),
  amount           NUMERIC(20,6) NOT NULL CHECK (amount > 0),
  currency         CHAR(3) NOT NULL REFERENCES currencies(code),
  cash_movement_id UUID UNIQUE,
  paid_by_id       UUID NOT NULL REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE transaction_documents (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  kind           TEXT NOT NULL,
  storage_key    TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE payout_verification_codes (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id   UUID NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  code_hash        TEXT NOT NULL,          -- HMAC-SHA256; plaintext never stored
  code_length      SMALLINT NOT NULL,
  config_snapshot  JSONB NOT NULL,
  issued_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at       TIMESTAMPTZ NOT NULL,
  attempts         INT NOT NULL DEFAULT 0,
  max_attempts     INT NOT NULL,
  locked_until     TIMESTAMPTZ,
  used_at          TIMESTAMPTZ,
  revoked_at       TIMESTAMPTZ,
  superseded_by_id UUID UNIQUE REFERENCES payout_verification_codes(id),
  issued_by_id     UUID REFERENCES users(id)
);
CREATE INDEX pvc_tx_issued_idx ON payout_verification_codes(transaction_id, issued_at);
-- At most one live (unused, unrevoked, unsuperseded) code per transaction.
CREATE UNIQUE INDEX pvc_one_live_per_tx ON payout_verification_codes(transaction_id)
  WHERE used_at IS NULL AND revoked_at IS NULL AND superseded_by_id IS NULL;

-- ───────────── Cash ─────────────

CREATE TABLE cash_sessions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id),
  branch_id       UUID NOT NULL REFERENCES branches(id),
  currency        CHAR(3) NOT NULL REFERENCES currencies(code),
  opening_balance NUMERIC(20,6) NOT NULL DEFAULT 0,
  counted_closing NUMERIC(20,6),
  status          cash_session_status NOT NULL DEFAULT 'OPEN',
  opened_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at       TIMESTAMPTZ
);
CREATE INDEX cash_sessions_user_idx ON cash_sessions(user_id, status);

CREATE TABLE cash_movements (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id        UUID NOT NULL REFERENCES branches(id),
  cash_session_id  UUID REFERENCES cash_sessions(id),
  type             cash_movement_type NOT NULL,
  direction        cash_direction NOT NULL,
  currency         CHAR(3) NOT NULL REFERENCES currencies(code),
  amount           NUMERIC(20,6) NOT NULL CHECK (amount > 0),
  transaction_id   UUID REFERENCES transactions(id),
  created_by_id    UUID NOT NULL REFERENCES users(id),
  idempotency_key  TEXT UNIQUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX cash_movements_branch_idx ON cash_movements(branch_id, currency, created_at);
CREATE INDEX cash_movements_tx_idx ON cash_movements(transaction_id);

CREATE TABLE cash_counts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id       UUID NOT NULL REFERENCES branches(id),
  cash_session_id UUID REFERENCES cash_sessions(id),
  currency        CHAR(3) NOT NULL REFERENCES currencies(code),
  counted_amount  NUMERIC(20,6) NOT NULL,
  expected_amount NUMERIC(20,6) NOT NULL,
  discrepancy     NUMERIC(20,6) NOT NULL,
  counted_by_id   UUID NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ───────────── Ledger ─────────────

CREATE TABLE accounts (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  type       account_type NOT NULL,
  currency   CHAR(3) NOT NULL REFERENCES currencies(code),
  branch_id  UUID REFERENCES branches(id),
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX accounts_type_currency_idx ON accounts(type, currency);

CREATE TABLE ledger_transactions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference       TEXT NOT NULL UNIQUE,
  description     TEXT NOT NULL,
  transaction_id  UUID REFERENCES transactions(id),
  posted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_id   UUID REFERENCES users(id),
  idempotency_key TEXT UNIQUE
);
CREATE INDEX ledger_transactions_tx_idx ON ledger_transactions(transaction_id);

CREATE TABLE ledger_entries (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ledger_transaction_id UUID NOT NULL REFERENCES ledger_transactions(id) ON DELETE RESTRICT,
  account_id            UUID NOT NULL REFERENCES accounts(id),
  side                  entry_side NOT NULL,
  amount                NUMERIC(20,6) NOT NULL CHECK (amount > 0),
  currency              CHAR(3) NOT NULL REFERENCES currencies(code)
);
CREATE INDEX ledger_entries_account_idx ON ledger_entries(account_id);
CREATE INDEX ledger_entries_tx_idx ON ledger_entries(ledger_transaction_id);

CREATE TABLE branch_obligations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  debtor_branch_id   UUID NOT NULL REFERENCES branches(id),   -- paid out; owed reimbursement
  creditor_branch_id UUID NOT NULL REFERENCES branches(id),   -- collected cash; owes it
  currency          CHAR(3) NOT NULL REFERENCES currencies(code),
  amount            NUMERIC(20,6) NOT NULL CHECK (amount > 0),
  transaction_id    UUID UNIQUE REFERENCES transactions(id),
  status            obligation_status NOT NULL DEFAULT 'OPEN',
  settled_at        TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX branch_obligations_status_idx ON branch_obligations(status, currency);

CREATE TABLE branch_settlements (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_branch_id UUID NOT NULL REFERENCES branches(id),
  to_branch_id   UUID NOT NULL REFERENCES branches(id),
  currency       CHAR(3) NOT NULL REFERENCES currencies(code),
  amount         NUMERIC(20,6) NOT NULL CHECK (amount > 0),
  reference      TEXT,
  settled_by_id  UUID NOT NULL REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE reconciliations (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id    UUID NOT NULL REFERENCES branches(id),
  currency     CHAR(3) NOT NULL REFERENCES currencies(code),
  period_from  TIMESTAMPTZ NOT NULL,
  period_to    TIMESTAMPTZ NOT NULL,
  expected     NUMERIC(20,6) NOT NULL,
  actual       NUMERIC(20,6) NOT NULL,
  variance     NUMERIC(20,6) NOT NULL,
  status       TEXT NOT NULL DEFAULT 'OPEN',
  created_by_id UUID NOT NULL REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ───────────── Notifications ─────────────

CREATE TABLE notification_templates (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key                   TEXT NOT NULL,
  language              TEXT NOT NULL DEFAULT 'en',
  body                  TEXT NOT NULL,
  provider_template_name TEXT,
  approved              BOOLEAN NOT NULL DEFAULT FALSE,
  active                BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_id         UUID REFERENCES users(id),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (key, language)
);

CREATE TABLE notification_logs (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id     UUID REFERENCES transactions(id),
  channel            TEXT NOT NULL DEFAULT 'WHATSAPP',
  template_key       TEXT NOT NULL,
  to_phone           TEXT NOT NULL,
  payload            JSONB NOT NULL DEFAULT '{}'::jsonb,
  status             notification_status NOT NULL DEFAULT 'PENDING',
  provider_message_id TEXT UNIQUE,
  idempotency_key    TEXT NOT NULL UNIQUE,
  attempts           INT NOT NULL DEFAULT 0,
  next_attempt_at    TIMESTAMPTZ,
  last_error         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notification_logs_status_idx ON notification_logs(status, next_attempt_at);
CREATE INDEX notification_logs_tx_idx ON notification_logs(transaction_id);

CREATE TABLE notification_webhook_events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_event_id TEXT NOT NULL UNIQUE,
  payload           JSONB NOT NULL,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at      TIMESTAMPTZ
);

-- ───────────── Real-time & governance ─────────────

CREATE TABLE outbox_events (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seq          BIGSERIAL UNIQUE,
  topic        TEXT NOT NULL,
  event_type   TEXT NOT NULL,
  payload      JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);
CREATE INDEX outbox_unpublished_idx ON outbox_events(seq) WHERE published_at IS NULL;

CREATE TABLE audit_logs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seq         BIGSERIAL UNIQUE,
  actor_id    UUID REFERENCES users(id),
  action      TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT,
  before      JSONB,
  after       JSONB,
  reason      TEXT,
  ip_address  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_entity_idx ON audit_logs(entity_type, entity_id);
CREATE INDEX audit_actor_idx ON audit_logs(actor_id, created_at);

CREATE TABLE idempotency_keys (
  key           TEXT NOT NULL,
  scope         TEXT NOT NULL,
  request_hash  TEXT NOT NULL,
  response_code INT,
  response_body JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (key, scope)
);
CREATE INDEX idempotency_expires_idx ON idempotency_keys(expires_at);

-- ───────────── Append-only enforcement ─────────────

CREATE OR REPLACE FUNCTION reject_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only: % not permitted', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER transaction_events_append_only BEFORE UPDATE OR DELETE ON transaction_events
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER ledger_transactions_append_only BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER cash_movements_append_only BEFORE UPDATE OR DELETE ON cash_movements
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER configuration_versions_append_only BEFORE UPDATE OR DELETE ON configuration_versions
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- Completed financial records cannot be deleted (Section 11, rule 6).
CREATE OR REPLACE FUNCTION forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'deletion of % rows is not permitted', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER transactions_no_delete BEFORE DELETE ON transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER payouts_no_delete BEFORE DELETE ON transaction_payouts
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER payments_no_delete BEFORE DELETE ON transaction_payments
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();

COMMIT;
