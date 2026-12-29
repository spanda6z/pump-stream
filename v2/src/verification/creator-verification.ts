import { createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto";
import type { Pool } from "pg";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function decodeBase58(value: string): Buffer {
  if (!value || value.length > 128) throw new Error("Invalid base58 value");
  let number = 0n;
  for (const char of value) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) throw new Error("Invalid base58 value");
    number = number * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  for (let i = 0; i < value.length && value[i] === "1"; i++) bytes.unshift(0);
  return Buffer.from(bytes);
}

export function verifyEd25519WalletSignature(
  walletAddress: string,
  message: string,
  signatureBase58: string
): boolean {
  try {
    const publicKey = decodeBase58(walletAddress);
    const signature = decodeBase58(signatureBase58);
    if (publicKey.length !== 32 || signature.length !== 64) return false;
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, publicKey]),
      format: "der",
      type: "spki"
    });
    return verifySignature(null, Buffer.from(message, "utf8"), key, signature);
  } catch {
    return false;
  }
}

export function creatorChallengeExpired(expiresAt: Date, now = new Date()): boolean {
  return expiresAt.getTime() <= now.getTime();
}

export interface CreatorChallenge {
  id: string;
  message: string;
  expiresAt: Date;
}

export function buildCreatorChallenge(randomCode: string): string {
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(randomCode)) throw new Error("Invalid challenge code");
  return `PumpStream verification: ${randomCode} | expires in 10 min`;
}

export class CreatorVerificationService {
  constructor(private readonly pool: Pool, private readonly now: () => Date = () => new Date()) {}

  async issueForToken(userId: string, tokenMint: string, expectedWallet: string): Promise<CreatorChallenge> {
    if (decodeBase58(expectedWallet).length !== 32) throw new Error("Invalid creator wallet");
    const token = await this.pool.query(
      "SELECT id FROM tokens WHERE mint_address=$1 AND creator_wallet=$2",
      [tokenMint, expectedWallet]
    );
    if (!token.rowCount) throw new Error("Token and Pump.fun creator wallet do not match");
    const randomCode = randomBytes(32).toString("base64url");
    const message = buildCreatorChallenge(randomCode);
    const expiresAt = new Date(this.now().getTime() + 10 * 60 * 1000);
    const nonceHash = createHash("sha256").update(randomCode).digest("hex");
    const messageHash = createHash("sha256").update(message).digest("hex");
    const result = await this.pool.query(
      `INSERT INTO verification_challenges
       (user_id, order_id, token_mint, expected_wallet, nonce_hash, message_hash, expires_at)
       VALUES ($1,NULL,$2,$3,$4,$5,$6) RETURNING id`,
      [userId, tokenMint, expectedWallet, nonceHash, messageHash, expiresAt]
    );
    return { id: String(result.rows[0].id), message, expiresAt };
  }

  async issue(userId: string, orderId: string, expectedWallet: string): Promise<CreatorChallenge> {
    if (decodeBase58(expectedWallet).length !== 32) throw new Error("Invalid creator wallet");
    const order = await this.pool.query(
      `SELECT o.id FROM orders o
       JOIN tokens t ON t.id=o.token_id
       WHERE o.id=$1 AND o.user_id=$2 AND o.status='awaiting_creator_verification'
         AND t.creator_wallet=$3`,
      [orderId, userId, expectedWallet]
    );
    if (!order.rowCount) throw new Error("Order, user, and Pump.fun creator wallet do not match");
    const randomCode = randomBytes(32).toString("base64url");
    const message = buildCreatorChallenge(randomCode);
    const expiresAt = new Date(this.now().getTime() + 10 * 60 * 1000);
    const nonceHash = createHash("sha256").update(randomCode).digest("hex");
    const messageHash = createHash("sha256").update(message).digest("hex");
    const result = await this.pool.query(
      `INSERT INTO verification_challenges
       (user_id, order_id, expected_wallet, nonce_hash, message_hash, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [userId, orderId, expectedWallet, nonceHash, messageHash, expiresAt]
    );
    return { id: String(result.rows[0].id), message, expiresAt };
  }

  async verifyMessage(challengeId: string, userId: string, message: string, signatureBase58: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `SELECT expected_wallet, message_hash, expires_at, consumed_at, order_id, attempt_count
         FROM verification_challenges WHERE id=$1 AND user_id=$2 FOR UPDATE`,
        [challengeId, userId]
      );
      if (!result.rowCount) { await client.query("ROLLBACK"); return false; }
      const row = result.rows[0];
      if (row.consumed_at || Number(row.attempt_count) >= 5 || new Date(row.expires_at).getTime() <= this.now().getTime()
          || createHash("sha256").update(message).digest("hex") !== row.message_hash
          || !verifyEd25519WalletSignature(row.expected_wallet, message, signatureBase58)) {
        await client.query(
          "UPDATE verification_challenges SET attempt_count=attempt_count+1 WHERE id=$1",
          [challengeId]
        );
        await client.query("COMMIT");
        return false;
      }
      const consumed = await client.query(
        `UPDATE verification_challenges SET consumed_at=now(), verified_at=now()
         WHERE id=$1 AND consumed_at IS NULL AND expires_at>now() RETURNING id`,
        [challengeId]
      );
      if (!consumed.rowCount) { await client.query("ROLLBACK"); return false; }
      if (row.order_id) {
        const orderUpdate = await client.query(
          `UPDATE orders SET creator_wallet=$2, creator_verified_at=now(),
           creator_verification_method='wallet_signature', status='awaiting_content', updated_at=now()
           WHERE id=$1 AND user_id=$3 AND status='awaiting_creator_verification' RETURNING id`,
          [row.order_id, row.expected_wallet, userId]
        );
        if (!orderUpdate.rowCount) { await client.query("ROLLBACK"); return false; }
      }
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  /**
   * Attach a successfully verified pre-order challenge to the order created by
   * the later content/pricing flow. The claim and order transition are atomic;
   * an already-linked challenge or mismatched token/user cannot be reused.
   */
  async attachVerifiedChallengeToOrder(challengeId: string, userId: string, orderId: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const orderResult = await client.query(
        `SELECT o.id, o.status, t.mint_address, t.creator_wallet
         FROM orders o
         JOIN tokens t ON t.id=o.token_id
         WHERE o.id=$1 AND o.user_id=$2
         FOR UPDATE OF o`,
        [orderId, userId]
      );
      if (!orderResult.rowCount) {
        await client.query("ROLLBACK");
        return false;
      }
      const order = orderResult.rows[0];
      if (order.status !== "awaiting_creator_verification") {
        await client.query("ROLLBACK");
        return false;
      }

      const challengeResult = await client.query(
        `SELECT id, expected_wallet, verified_at
         FROM verification_challenges
         WHERE id=$1 AND user_id=$2 AND order_id IS NULL AND token_mint=$3
           AND consumed_at IS NOT NULL AND verified_at IS NOT NULL
         FOR UPDATE`,
        [challengeId, userId, order.mint_address]
      );
      if (!challengeResult.rowCount) {
        await client.query("ROLLBACK");
        return false;
      }
      const challenge = challengeResult.rows[0];
      if (challenge.expected_wallet !== order.creator_wallet) {
        await client.query("ROLLBACK");
        return false;
      }

      const linked = await client.query(
        `UPDATE verification_challenges
         SET order_id=$2, token_mint=NULL
         WHERE id=$1 AND order_id IS NULL AND token_mint=$3
         RETURNING id`,
        [challengeId, orderId, order.mint_address]
      );
      if (!linked.rowCount) {
        await client.query("ROLLBACK");
        return false;
      }
      const updated = await client.query(
        `UPDATE orders SET creator_wallet=$2, creator_verified_at=$3,
           creator_verification_method='wallet_signature', status='awaiting_content',
           updated_at=now()
         WHERE id=$1 AND user_id=$4 AND status='awaiting_creator_verification'
         RETURNING id`,
        [orderId, challenge.expected_wallet, challenge.verified_at, userId]
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

}
