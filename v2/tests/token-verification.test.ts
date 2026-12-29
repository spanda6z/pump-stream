import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { assertSolanaAddress, decodeBase58 } from "../src/tokens/validation.js";
import { DexScreenerTokenProvider } from "../src/tokens/dexscreener.js";
import { verifyEd25519WalletMessage } from "../src/verification/wallet-challenge.js";

function encodeBase58(input: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = BigInt("0x" + Buffer.from(input).toString("hex"));
  let encoded = "";
  while (value > 0n) {
    const remainder = Number(value % 58n);
    encoded = alphabet[remainder] + encoded;
    value /= 58n;
  }
  let zeroes = 0;
  while (zeroes < input.length && input[zeroes] === 0) zeroes++;
  return "1".repeat(zeroes) + (encoded || (zeroes ? "" : "1"));
}


const MINT = "So11111111111111111111111111111111111111112";

describe("Solana address validation", () => {
  it("accepts a valid 32-byte address", () => expect(assertSolanaAddress(MINT)).toBe(MINT));
  it("rejects invalid base58", () => expect(() => assertSolanaAddress("0OIl")).toThrow());
  it("rejects values with the wrong decoded length", () => expect(() => assertSolanaAddress("111")).toThrow(/32-byte/));
  it("decodes leading zero bytes", () => expect(decodeBase58("111").length).toBe(3));
});

describe("creator wallet signature verification", () => {
  it("accepts a valid Ed25519 signature from the expected wallet", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const rawPublicKey = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
    const wallet = encodeBase58(rawPublicKey);
    const message = "PumpStream test challenge";
    const signature = encodeBase58(sign(null, Buffer.from(message), privateKey));
    expect(verifyEd25519WalletMessage(wallet, message, signature)).toBe(true);
  });

  it("rejects a signature made by a different wallet", () => {
    const expected = generateKeyPairSync("ed25519");
    const attacker = generateKeyPairSync("ed25519");
    const wallet = encodeBase58(expected.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
    const message = "PumpStream test challenge";
    const signature = encodeBase58(sign(null, Buffer.from(message), attacker.privateKey));
    expect(verifyEd25519WalletMessage(wallet, message, signature)).toBe(false);
  });
});

describe("DexScreener lookup", () => {
  it("selects the most liquid Solana pair for the requested base mint", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ pairs: [
      { chainId: "ethereum", pairAddress: "eth", baseToken: { address: MINT, name: "Wrong", symbol: "W" }, liquidity: { usd: 999999 } },
      { chainId: "solana", pairAddress: "low", dexId: "raydium", baseToken: { address: MINT, name: "Pump Token", symbol: "PUMP" }, liquidity: { usd: 100 } },
      { chainId: "solana", pairAddress: "high", dexId: "raydium", baseToken: { address: MINT, name: "Pump Token", symbol: "PUMP" }, liquidity: { usd: 500 }, priceUsd: "0.12", marketCap: 120000, volume: { h24: 4000 } }
    ] }), { status: 200 }));
    const provider = new DexScreenerTokenProvider(fetcher);
    const result = await provider.lookup(MINT);
    expect(result.pairAddress).toBe("high");
    expect(result.marketCapUsd).toBe(120000);
    expect(result.source).toBe("dexscreener");
  });

  it("rejects a token with no Solana pair", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ pairs: [] }), { status: 200 }));
    await expect(new DexScreenerTokenProvider(fetcher).lookup(MINT)).rejects.toThrow(/No Solana market pair/);
  });

  it("rejects malformed provider responses", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ nope: true }), { status: 200 }));
    await expect(new DexScreenerTokenProvider(fetcher).lookup(MINT)).rejects.toThrow(/invalid response/);
  });
});
