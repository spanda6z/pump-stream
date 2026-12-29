-- Payment ledger invariants. Provider keys stay outside PostgreSQL; only opaque references are stored.
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS provider_idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS swept_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sweep_reference TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_idempotency_idx
  ON payments(provider_idempotency_key) WHERE provider_idempotency_key IS NOT NULL;

ALTER TABLE payments
  ADD CONSTRAINT payments_received_not_above_safety_bound
  CHECK (received_amount_lamports <= 9223372036854775807);

ALTER TABLE payment_transactions
  ADD CONSTRAINT payment_transactions_signature_nonempty
  CHECK (length(signature) BETWEEN 32 AND 128);

COMMENT ON COLUMN payments.provider_deposit_id IS
  'Opaque custody-provider deposit identifier; never a private key or seed phrase.';
COMMENT ON COLUMN payments.swept_at IS
  'Timestamp of provider-confirmed sweep to treasury; deposit-wallet secrets remain with custody provider.';
