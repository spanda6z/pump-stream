import { describe, expect, it, vi } from "vitest";
import { DexScreenerTokenProvider } from "../src/tokens/dexscreener.js";

const mint = "So11111111111111111111111111111111111111112";
const pair = (overrides: Record<string, unknown> = {}) => ({
  chainId: "solana",
  dexId: "raydium",
  pairAddress: "pair-1",
  url: "https://dexscreener.com/solana/pair-1",
  baseToken: { address: mint, name: "Example Token", symbol: "EX" },
  priceUsd: "0.0123",
  marketCap: 123456,
  fdv: 150000,
  liquidity: { usd: 5000 },
  volume: { h24: 9000 },
  ...overrides
});

function fetchResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

describe("DexScreenerTokenProvider", () => {
  it("selects the matching Solana mint pair with the highest liquidity", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(fetchResponse({
      pairs: [
        pair({ pairAddress: "lower-liquidity", liquidity: { usd: 100 } }),
        pair({ pairAddress: "higher-liquidity", liquidity: { usd: 5000 } }),
        pair({ chainId: "ethereum", pairAddress: "wrong-chain", liquidity: { usd: 999999 } }),
        pair({ baseToken: { address: "11111111111111111111111111111111", name: "Other", symbol: "OTHER" }, pairAddress: "wrong-mint" })
      ]
    }));

    const result = await new DexScreenerTokenProvider(fetcher).lookup(mint);

    expect(result.pairAddress).toBe("higher-liquidity");
    expect(result.mintAddress).toBe(mint);
    expect(result.name).toBe("Example Token");
    expect(result.marketCapUsd).toBe(123456);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("rejects a mint with no matching Solana market pair", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(fetchResponse({
      pairs: [pair({ chainId: "ethereum" })]
    }));

    await expect(new DexScreenerTokenProvider(fetcher).lookup(mint))
      .rejects.toThrow("No Solana market pair found for this mint");
  });

  it("rejects malformed provider responses", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(fetchResponse({ pairs: "not-an-array" }));

    await expect(new DexScreenerTokenProvider(fetcher).lookup(mint))
      .rejects.toThrow("invalid response");
  });

  it("reports provider HTTP failures without parsing them as token data", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(fetchResponse({}, 503));

    await expect(new DexScreenerTokenProvider(fetcher).lookup(mint))
      .rejects.toThrow("HTTP 503");
  });

  it("rejects invalid Solana addresses before making a network request", async () => {
    const fetcher = vi.fn<typeof fetch>();

    await expect(new DexScreenerTokenProvider(fetcher).lookup("not-a-mint"))
      .rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
