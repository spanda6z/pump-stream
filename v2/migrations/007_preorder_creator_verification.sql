-- Creator ownership is verified before a priced order exists in the specified flow.
ALTER TABLE verification_challenges ALTER COLUMN order_id DROP NOT NULL;
ALTER TABLE verification_challenges ADD COLUMN token_mint TEXT;
ALTER TABLE verification_challenges ADD CONSTRAINT verification_challenges_target_check
  CHECK ((order_id IS NOT NULL AND token_mint IS NULL) OR (order_id IS NULL AND token_mint IS NOT NULL));
CREATE INDEX verification_challenges_user_mint_idx
  ON verification_challenges(user_id, token_mint, created_at DESC)
  WHERE token_mint IS NOT NULL;
