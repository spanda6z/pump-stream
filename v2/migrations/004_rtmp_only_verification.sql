-- V2 uses operational RTMP credential possession only; it does not assert token ownership.
ALTER TYPE order_status RENAME VALUE 'awaiting_creator_verification' TO 'awaiting_rtmp_credentials';

ALTER TABLE orders
  RENAME COLUMN creator_verified_at TO rtmp_credentials_verified_at;
ALTER TABLE orders DROP COLUMN creator_wallet;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_creator_verification_method_check;
ALTER TABLE orders
  ADD CONSTRAINT orders_creator_verification_method_check
  CHECK (creator_verification_method IS NULL OR creator_verification_method = 'rtmp_credential_possession');

ALTER TABLE tokens DROP COLUMN IF EXISTS creator_wallet;
DROP TABLE IF EXISTS verification_challenges;
