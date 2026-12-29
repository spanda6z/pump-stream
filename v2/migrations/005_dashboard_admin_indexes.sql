-- Read paths used by the user dashboard and admin overview.
CREATE INDEX IF NOT EXISTS streams_created_id_idx ON streams(created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS payment_transactions_payment_observed_idx
  ON payment_transactions(payment_id,observed_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_recent_idx ON audit_logs(occurred_at DESC);
