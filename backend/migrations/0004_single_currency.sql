-- Gamchy operates in one currency: every transfer is sent and paid out in US dollars (decision D-023).
-- Exchange rates are no longer used. The exchange_rates table and the transactions' rate columns stay,
-- read-only, so transfers made before this change keep the rate they were made at.

-- The operating currency is configuration, not code.
INSERT INTO currencies (code, name) VALUES ('USD', 'US Dollar') ON CONFLICT (code) DO NOTHING;
INSERT INTO system_settings (key, value) VALUES ('transfers.currency', '"USD"') ON CONFLICT (key) DO NOTHING;

-- Every branch collects and pays out in the operating currency.
UPDATE branches SET currency_code = 'USD', updated_at = now() WHERE currency_code <> 'USD';

-- New transfers can no longer convert between currencies. NOT VALID: earlier converted transfers stay as recorded.
ALTER TABLE transactions
  ADD CONSTRAINT transactions_single_currency CHECK (send_currency = payout_currency) NOT VALID;

COMMENT ON TABLE exchange_rates IS 'Historical only: transfers no longer convert currencies (migration 0004).';
