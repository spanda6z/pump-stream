import { createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto";
import type { Pool } from "pg";
import { decodeBase58, assertSolanaAddress } from "../tokens/validation.js";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const CHALLENGE_TTL_SECONDS = 600;
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

function publicKey(wallet: string) {
  const raw = Buffer.from(decodeBase58(assertSolanaAddress(wallet)));
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

export interface CreatorChallenge { id: string; message: string; wallet: string; expiresAt: string }

export async function createCreatorChallenge(pool: Pool, input: { userId: string; orderId: string; creatorWallet: string }): Promise<CreatorChallenge> {
  const wallet = assertSolanaAddress(input.creatorWallet);
  const code = randomBytes(24).toString("base64url");
  const message = `PumpStream verification: ${code} | expires in 10 min`;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const order = await client.query("SELECT id FROM orders WHERE id=$1 AND user_id=$2 FOR UPDATE", [input.orderId, input.userId]);
    if (!order.rowCount) throw new Error("Order not found for this user");
    await client.query("UPDATE verification_challenges SET consumed_at=now() WHERE order_id=$1 AND user_id=$2 AND consumed_at IS NULL", [input.orderId, input.userId]);
    const inserted = await client.query(
      "INSERT INTO verification_challenges (user_id,order_id,expected_wallet,nonce_hash,message_hash,expires_at,verification_method) VALUES($1,$2,$3,$4,$5,now()+($6::text || ' seconds')::interval,'wallet_signature') RETURNING id,expires_at",
      [input.userId,input.orderId,wallet,digest(code),digest(message),CHALLENGE_TTL_SECONDS]
    );
    await client.query("COMMIT");
    return { id: String(inserted.rows[0].id), message, wallet, expiresAt: new Date(inserted.rows[0].expires_at).toISOString() };
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

export async function verifyCreatorSignature(pool: Pool, input: { userId: string; orderId: string; challengeId: string; message: string; signatureBase58: string; wallet: string }): Promise<boolean> {
  const wallet = assertSolanaAddress(input.wallet);
  const signature = Buffer.from(decodeBase58(input.signatureBase58));
  if (signature.length !== 64) return false;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      "SELECT id,expected_wallet,message_hash,expires_at,consumed_at FROM verification_challenges WHERE id=$1 AND user_id=$2 AND order_id=$3 FOR UPDATE",
      [input.challengeId,input.userId,input.orderId]
    );
    if (!result.rowCount) { await client.query("ROLLBACK"); return false; }
    const challenge = result.rows[0];
    if (challenge.consumed_at || new Date(challenge.expires_at).getTime() <= Date.now() ||
        challenge.expected_wallet !== wallet || digest(input.message) !== challenge.message_hash) {
      await client.query("ROLLBACK"); return false;
    }
    let valid = false;
    try { valid = verifySignature(null, Buffer.from(input.message,"utf8"), publicKey(wallet), signature); }
    catch { valid = false; }
    if (!valid) {
      await client.query("UPDATE verification_challenges SET attempt_count=attempt_count+1 WHERE id=$1",[input.challengeId]);
      await client.query("COMMIT"); return false;
    }
    const consumed = await client.query(
      "UPDATE verification_challenges SET consumed_at=now(),verified_at=now() WHERE id=$1 AND consumed_at IS NULL AND expires_at>now() RETURNING id",
      [input.challengeId]
    );
    if (!consumed.rowCount) { await client.query("ROLLBACK"); return false; }
    const updated = await client.query(
      "UPDATE orders SET creator_wallet=$1,creator_verified_at=now(),creator_verification_method='wallet_signature',status='awaiting_content',updated_at=now() WHERE id=$2 AND user_id=$3 AND status='awaiting_creator_verification' RETURNING id",
      [wallet,input.orderId,input.userId]
    );
    if (!updated.rowCount) { await client.query("ROLLBACK"); return false; }
    await client.query("COMMIT"); return true;
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}
