-- Align the existing schema with wallet-signature creator verification.
-- The initial schema already defines the enum value, wallet columns, and challenge table.
UPDATE orders SET creator_verification_method = NULL, creator_verified_at = NULL
WHERE creator_verification_method = 'rtmp_credential_possession';
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_creator_verification_method_check;
ALTER TABLE orders ADD CONSTRAINT orders_creator_verification_method_check
  CHECK (creator_verification_method IS NULL OR creator_verification_method = 'wallet_signature');
ALTER TABLE verification_challenges DROP CONSTRAINT IF EXISTS verification_challenges_verification_method_check;
ALTER TABLE verification_challenges ADD CONSTRAINT verification_challenges_verification_method_check
  CHECK (verification_method = 'wallet_signature');
CREATE INDEX IF NOT EXISTS verification_challenges_order_idx
  ON verification_challenges(order_id, created_at DESC);
