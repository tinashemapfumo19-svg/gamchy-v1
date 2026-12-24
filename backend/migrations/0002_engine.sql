-- Gamchy — migration 0002: support for the configuration, transaction, ledger,
-- payout, real-time and notification engines (Steps A–F). Additive only.

BEGIN;

-- Customer category drives category-specific fee rules (fee_rules.customer_category).
ALTER TABLE customers ADD COLUMN category TEXT;
CREATE INDEX customers_phone_idx ON customers(phone);

-- Daily counter for transaction references GAM-YYYYMMDD-NNNN (UTC day).
CREATE TABLE reference_counters (
  day        DATE PRIMARY KEY,
  last_value INT NOT NULL CHECK (last_value > 0)
);

-- Track password changes (first-login enforcement, audit).
ALTER TABLE users ADD COLUMN password_changed_at TIMESTAMPTZ;

-- Notifications: language and an encrypted slot for secret parameters (payout codes).
-- secret_enc is AES-GCM ciphertext and is cleared once the provider accepts the message.
ALTER TABLE notification_logs ADD COLUMN language TEXT NOT NULL DEFAULT 'en';
ALTER TABLE notification_logs ADD COLUMN secret_enc TEXT;

-- ───────────── Ledger integrity (defence in depth) ─────────────
-- The application rejects unbalanced journals before writing; this deferred constraint
-- trigger re-checks at COMMIT that every ledger transaction balances per currency.
CREATE OR REPLACE FUNCTION check_ledger_balance() RETURNS trigger AS $$
DECLARE
  bad RECORD;
BEGIN
  SELECT currency,
         SUM(CASE WHEN side = 'DEBIT' THEN amount ELSE -amount END) AS net
    INTO bad
    FROM ledger_entries
   WHERE ledger_transaction_id = NEW.ledger_transaction_id
   GROUP BY currency
  HAVING SUM(CASE WHEN side = 'DEBIT' THEN amount ELSE -amount END) <> 0
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'ledger transaction % is unbalanced in % (net %)',
      NEW.ledger_transaction_id, bad.currency, bad.net
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_ledger_balance();

-- An entry's currency must match its account's currency.
CREATE OR REPLACE FUNCTION check_ledger_entry_currency() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.account_id AND a.currency = NEW.currency) THEN
    RAISE EXCEPTION 'ledger entry currency % does not match account currency', NEW.currency
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_entries_currency_match BEFORE INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION check_ledger_entry_currency();

-- Outbox lookups by topic for replay.
CREATE INDEX outbox_topic_seq_idx ON outbox_events(topic, seq);

COMMIT;
