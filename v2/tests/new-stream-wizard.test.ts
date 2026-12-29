import { describe, expect, it } from "vitest";
import { formatTokenPreview } from "../src/telegram/new-stream-wizard.js";
import type { TokenMarketSnapshot } from "../src/tokens/dexscreener.js";

const token: TokenMarketSnapshot = {
  mintAddress: "So11111111111111111111111111111111111111112",
  name: "Example Token",
  symbol: "EX",
  chainId: "solana",
  dexId: "raydium",
  pairAddress: "pair-address",
  priceUsd: "0.0123",
  marketCapUsd: 123456,
  fdvUsd: 150000,
  liquidityUsd: 5000,
  volume24hUsd: 9000,
  pairUrl: null,
  fetchedAt: "2026-12-29T00:00:00.000Z",
  source: "dexscreener"
};

describe("new stream token wizard", () => {
  it("shows the mint and public market snapshot for confirmation", () => {
    const preview = formatTokenPreview(token);
    expect(preview).toContain(token.mintAddress);
    expect(preview).toContain("Example Token ($EX)");
    expect(preview).toContain("$123,456");
    expect(preview).toContain("Market data is provided by DexScreener");
  });

  it("labels missing market data as unavailable", () => {
    const preview = formatTokenPreview({ ...token, marketCapUsd: null, liquidityUsd: null });
    expect(preview).toContain("Market cap: Unavailable");
    expect(preview).toContain("Liquidity: Unavailable");
  });
});
