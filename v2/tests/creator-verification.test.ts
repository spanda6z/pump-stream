import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CreatorVerificationService, creatorChallengeExpired, verifyEd25519WalletSignature } from "../src/verification/creator-verification.js";

const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58Encode(bytes: Buffer): string {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) + BigInt(byte);
  let encoded = "";
  while (value > 0n) {
    const remainder = Number(value % 58n);
    encoded = alphabet[remainder] + encoded;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded || "1";
}

describe("creator wallet Ed25519 verification", () => {
  it("accepts a valid signature from the expected wallet", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const rawPublicKey = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
    const wallet = base58Encode(rawPublicKey);
    const message = "PumpStream verification: test_nonce_1234567890123456 | expires in 10 min";
    const signature = base58Encode(sign(null, Buffer.from(message, "utf8"), privateKey));
    expect(verifyEd25519WalletSignature(wallet, message, signature)).toBe(true);
  });

  it("rejects a signature made by a different wallet", () => {
    const expected = generateKeyPairSync("ed25519");
    const other = generateKeyPairSync("ed25519");
    const wallet = base58Encode(expected.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
    const message = "PumpStream verification: test_nonce_1234567890123456 | expires in 10 min";
    const signature = base58Encode(sign(null, Buffer.from(message, "utf8"), other.privateKey));
    expect(verifyEd25519WalletSignature(wallet, message, signature)).toBe(false);
  });

  it("rejects malformed wallet and signature encodings", () => {
    expect(verifyEd25519WalletSignature("not-a-wallet", "message", "bad")).toBe(false);
  });

  it("treats a challenge at its expiry instant as expired", () => {
    const expiresAt = new Date("2026-12-29T12:10:00.000Z");
    expect(creatorChallengeExpired(expiresAt, new Date("2026-12-29T12:10:00.000Z"))).toBe(true);
    expect(creatorChallengeExpired(expiresAt, new Date("2026-12-29T12:09:59.999Z"))).toBe(false);
  });
});


describe("verified pre-order challenge handoff", () => {
  function makePool(options: { challengeWallet?: string; mint?: string; orderStatus?: string } = {}) {
    const calls: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        calls.push(sql);
        if (sql.includes("SELECT o.id, o.status")) return {
          rowCount: 1,
          rows: [{ id: "order-1", status: options.orderStatus ?? "awaiting_creator_verification",
            mint_address: options.mint ?? "mint-1", creator_wallet: "creator-wallet" }]
        };
        if (sql.includes("SELECT id, expected_wallet")) return {
          rowCount: 1,
          rows: [{ id: "challenge-1", expected_wallet: options.challengeWallet ?? "creator-wallet",
            verified_at: new Date("2026-12-29T12:00:00Z") }]
        };
        if (sql.includes("UPDATE verification_challenges")) return { rowCount: 1, rows: [{ id: "challenge-1" }] };
        if (sql.includes("UPDATE orders")) return { rowCount: 1, rows: [{ id: "order-1" }] };
        return { rowCount: 0, rows: [] };
      }),
      release: vi.fn()
    };
    const pool = { connect: vi.fn(async () => client) };
    return { pool, client, calls };
  }

  it("atomically links a verified token challenge to its matching order", async () => {
    const { pool, client, calls } = makePool();
    const service = new CreatorVerificationService(pool as never);
    await expect(service.attachVerifiedChallengeToOrder("challenge-1", "user-1", "order-1")).resolves.toBe(true);
    expect(calls[0]).toBe("BEGIN");
    expect(calls.at(-1)).toBe("COMMIT");
    expect(client.release).toHaveBeenCalledOnce();
    expect(calls.some(sql => sql.includes("SET order_id=$2, token_mint=NULL"))).toBe(true);
  });

  it("does not attach a challenge signed by a wallet other than the token creator", async () => {
    const { pool, client, calls } = makePool({ challengeWallet: "different-wallet" });
    const service = new CreatorVerificationService(pool as never);
    await expect(service.attachVerifiedChallengeToOrder("challenge-1", "user-1", "order-1")).resolves.toBe(false);
    expect(calls).toContain("ROLLBACK");
    expect(calls.some(sql => sql.includes("UPDATE orders"))).toBe(false);
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("does not attach a challenge to an order outside creator verification", async () => {
    const { pool, calls } = makePool({ orderStatus: "awaiting_content" });
    const service = new CreatorVerificationService(pool as never);
    await expect(service.attachVerifiedChallengeToOrder("challenge-1", "user-1", "order-1")).resolves.toBe(false);
    expect(calls).toContain("ROLLBACK");
    expect(calls.some(sql => sql.includes("SELECT id, expected_wallet"))).toBe(false);
  });
});
