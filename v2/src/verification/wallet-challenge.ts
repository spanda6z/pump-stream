import { createHash, randomBytes, timingSafeEqual, verify as verifySignature, createPublicKey } from "node:crypto";
import type { Pool } from "pg";
import { decodeBase58, assertSolanaAddress } from "../tokens/validation.js";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const CHALLENGE_TTL_MS = 10 * 60 * 1000;

export type WalletChallenge = {
  challengeId: string;
  walletAddress: string;
  message: string;
  expiresAt: string;
};

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function signatureBytes(signatureBase58: string): Uint8Array {
  const bytes = decodeBase58(signatureBase58);
  if (bytes.length !== 64) throw new Error("Wallet signature must be 64 bytes");
  return bytes;
}

export function verifyEd25519WalletMessage(
  walletAddress: string,
  message: string,
  signatureBase58: string
): boolean {
  const publicKey = decodeBase58(assertSolanaAddress(walletAddress));
  const signature = signatureBytes(signatureBase58);
  const key = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKey)]),
    format: "der",
    type: "spki"
  });
  return verifySignature(null, Buffer.from(message, "utf8"), key, Buffer.from(signature));
}

export async function createCreatorWalletChallenge(
  pool: Pool,
  userId: string,
  orderId: string
): Promise<WalletChallenge> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const order = await client.query<{
      id: string; user_id: string; mint_address: string; creator_wallet: string | null; status: string;
    }>(
      `SELECT o.id, o.user_id, t.mint_address, t.creator_wallet, o.status
       FROM orders o JOIN tokens t ON t.id = o.token_id
       WHERE o.id = $1 AND o.user_id = $2
       FOR UPDATE OF o`,
      [orderId, userId]
    );
    const row = order.rows[0];
    if (!row) throw new Error("Order not found");
    if (row.status !== "awaiting_creator_verification") throw new Error("Order is not awaiting creator verification");
    if (!row.creator_wallet) {
      throw new Error("Trusted creator wallet metadata is unavailable; creator verification cannot start");
    }

    const walletAddress = assertSolanaAddress(row.creator_wallet);
    const nonce = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
    const message = [
      "PumpStream creator wallet verification",
      "Version: 1",
      `User: ${userId}`,
      `Order: ${orderId}`,
      `Token mint: ${row.mint_address}`,
      `Creator wallet: ${walletAddress}`,
      `Nonce: ${nonce}`,
      `Expires at: ${expiresAt.toISOString()}`,
      "Sign this message to prove control of the creator wallet. No transaction will be sent."
    ].join("\n");

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO verification_challenges
       (user_id, order_id, expected_wallet, nonce_hash, message_hash, message_text, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [userId, orderId, walletAddress, sha256(nonce), sha256(message), message, expiresAt]
    );
    await client.query("COMMIT");
    return {
      challengeId: inserted.rows[0]!.id,
      walletAddress,
      message,
      expiresAt: expiresAt.toISOString()
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function verifyCreatorWalletChallenge(
  pool: Pool,
  userId: string,
  challengeId: string,
  signatureBase58: string
): Promise<{ walletAddress: string; orderId: string }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query<{
      id: string; user_id: string; order_id: string; expected_wallet: string;
      message_hash: string; nonce_hash: string; message_text: string | null; expires_at: Date; consumed_at: Date | null;
    }>(
      `SELECT id, user_id, order_id, expected_wallet, message_hash, nonce_hash, message_text, expires_at, consumed_at
       FROM verification_challenges
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [challengeId, userId]
    );
    const challenge = result.rows[0];
    if (!challenge) throw new Error("Verification challenge not found");
    if (challenge.consumed_at) throw new Error("Verification challenge has already been used");
    if (challenge.expires_at.getTime() <= Date.now()) throw new Error("Verification challenge expired");
    if (!challenge.message_text) throw new Error("Challenge message is unavailable; request a new challenge");
    const nonceLine = challenge.message_text.split("\n").find(line => line.startsWith("Nonce: "));
    if (!nonceLine || sha256(nonceLine.slice("Nonce: ".length)) !== challenge.nonce_hash) {
      throw new Error("Stored challenge nonce integrity check failed");
    }
    const expectedHash = Buffer.from(challenge.message_hash, "hex");
    const actualHash = Buffer.from(sha256(challenge.message_text), "hex");
    if (expectedHash.length !== actualHash.length || !timingSafeEqual(expectedHash, actualHash)) {
      throw new Error("Stored challenge integrity check failed");
    }
    if (!verifyEd25519WalletMessage(challenge.expected_wallet, challenge.message_text, signatureBase58)) {
      throw new Error("Wallet signature is invalid");
    }

    const consumed = await client.query(
      `UPDATE verification_challenges SET consumed_at = now(), verified_at = now()
       WHERE id = $1 AND consumed_at IS NULL AND expires_at > now()`,
      [challengeId]
    );
    if (consumed.rowCount !== 1) throw new Error("Verification challenge expired or already consumed");

    const updatedOrder = await client.query(
      `UPDATE orders SET creator_wallet = $1, creator_verified_at = now(),
         creator_verification_method = 'wallet_signature', updated_at = now()
       WHERE id = $2 AND user_id = $3 AND status = 'awaiting_creator_verification'`,
      [challenge.expected_wallet, challenge.order_id, userId]
    );
    if (updatedOrder.rowCount !== 1) throw new Error("Order is no longer awaiting creator verification");
    await client.query("COMMIT");
    return { walletAddress: challenge.expected_wallet, orderId: challenge.order_id };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
