-- Restore wallet-signature creator verification as the ownership gate.
-- RTMP credentials are separate broadcast secrets and are not an identity proof.
ALTER TYPE order_status RENAME VALUE 'awaiting_rtmp_credentials' TO 'awaiting_creator_verification';

ALTER TABLE orders RENAME COLUMN rtmp_credentials_verified_at TO creator_verified_at;
ALTER TABLE orders ADD COLUMN creator_wallet TEXT;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_creator_verification_method_check;
ALTER TABLE orders ADD CONSTRAINT orders_creator_verification_method_check
  CHECK (creator_verification_method IS NULL OR creator_verification_method = 'wallet_signature');

ALTER TABLE tokens ADD COLUMN creator_wallet TEXT;

CREATE TABLE verification_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  order_id UUID NOT NULL REFERENCES orders(id),
  expected_wallet TEXT NOT NULL,
  nonce_hash TEXT NOT NULL UNIQUE,
  message_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  verification_method TEXT NOT NULL DEFAULT 'wallet_signature'
    CHECK (verification_method = 'wallet_signature'),
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX verification_challenges_expiry_idx
  ON verification_challenges(expires_at) WHERE consumed_at IS NULL;
CREATE INDEX verification_challenges_order_idx
  ON verification_challenges(order_id, created_at DESC);

-- Legacy RTMP credential possession must never be recorded as creator verification.
UPDATE orders SET creator_verification_method = NULL, creator_verified_at = NULL
WHERE creator_verification_method = 'rtmp_credential_possession';
