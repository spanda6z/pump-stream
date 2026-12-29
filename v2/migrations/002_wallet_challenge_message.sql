-- Wallet challenge messages are public, short-lived and bound to one user/order/token.
-- Keep the exact signed bytes so verification never reconstructs a subtly different message.
ALTER TABLE verification_challenges
  ADD COLUMN IF NOT EXISTS message_text TEXT;

ALTER TABLE verification_challenges
  ADD CONSTRAINT verification_challenges_message_text_check
  CHECK (message_text IS NULL OR length(message_text) BETWEEN 1 AND 2048);
