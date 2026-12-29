import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { creatorChallengeExpired, verifyEd25519WalletSignature } from "../src/verification/creator-verification.js";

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
