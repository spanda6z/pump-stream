import { describe, expect, it } from "vitest";
import { formatTokenPreview } from "../src/telegram/new-stream-wizard.js";
import type { PumpFunCoin } from "../src/tokens/pumpfun.js";

const token: PumpFunCoin = {
  mint: "So11111111111111111111111111111111111111112",
  name: "Example Token",
  symbol: "EX",
  creator: "11111111111111111111111111111111",
  usdMarketCap: 123456,
  complete: false,
  lastTradeTimestamp: 1766966400,
  fetchedAt: 1766966400000,
  source: "pump.fun"
};

describe("new stream token wizard", () => {
  it("shows Pump.fun token details and creator wallet for confirmation", () => {
    const preview = formatTokenPreview(token);
    expect(preview).toContain(token.mint);
    expect(preview).toContain("Name: Example Token");
    expect(preview).toContain("Ticker: $EX");
    expect(preview).toContain("$123,456");
    expect(preview).toContain(token.creator);
    expect(preview).toContain("Bonding curve");
    expect(preview).toContain("Token data is provided by Pump.fun");
  });

  it("labels missing market cap as unavailable", () => {
    const preview = formatTokenPreview({ ...token, usdMarketCap: null });
    expect(preview).toContain("Market cap: Unavailable");
  });

  it("shows graduated status from Pump.fun metadata", () => {
    const preview = formatTokenPreview({ ...token, complete: true });
    expect(preview).toContain("Stage: Graduated");
  });
});
