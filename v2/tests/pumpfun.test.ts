import { describe, expect, it, vi } from "vitest";
import { HttpPumpFunClient, parsePumpFunMint } from "../src/tokens/pumpfun.js";

const mint = "So11111111111111111111111111111111111111112";
const creator = "11111111111111111111111111111111";
const coin = (overrides: Record<string, unknown> = {}) => ({
  mint, name: "Pump Example", symbol: "PUMP", creator, usd_market_cap: 12345.6,
  complete: false, last_trade_timestamp: 1700000000, ...overrides
});
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json" }
});

describe("parsePumpFunMint", () => {
  it("accepts a raw mint", () => expect(parsePumpFunMint(mint)).toBe(mint));
  it("accepts a Pump.fun coin link", () => expect(parsePumpFunMint(`https://pump.fun/coin/${mint}`)).toBe(mint));
  it("rejects other hosts and paths", () => {
    expect(() => parsePumpFunMint(`https://example.com/coin/${mint}`)).toThrow();
    expect(() => parsePumpFunMint(`https://pump.fun/${mint}`)).toThrow();
  });
});

describe("HttpPumpFunClient", () => {
  it("maps the documented fields from Pump.fun", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(coin()));
    const result = await new HttpPumpFunClient(fetcher).getCoin(mint);
    expect(result).toMatchObject({ mint, name: "Pump Example", symbol: "PUMP", creator, usdMarketCap: 12345.6, complete: false, source: "pump.fun" });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(`https://frontend-api-v3.pump.fun/coins-v2/${mint}`);
  });
  it("returns a not-found error for HTTP 404", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({}, 404));
    await expect(new HttpPumpFunClient(fetcher).getCoin(mint)).rejects.toThrow("not found");
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("rejects a response whose mint differs from the request", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(coin({ mint: creator })));
    await expect(new HttpPumpFunClient(fetcher).getCoin(mint)).rejects.toThrow("does not match");
  });
  it("rejects a missing creator wallet", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(coin({ creator: "" })));
    await expect(new HttpPumpFunClient(fetcher).getCoin(mint)).rejects.toThrow("missing its creator");
  });
  it("retries transient HTTP failures with backoff", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response({}, 503)).mockResolvedValueOnce(response(coin()));
    const sleep = vi.fn(async () => undefined);
    const result = await new HttpPumpFunClient(fetcher, { sleep }).getCoin(mint);
    expect(result.mint).toBe(mint);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledOnce();
  });
  it("uses a short cache to avoid repeated requests", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(coin()));
    const client = new HttpPumpFunClient(fetcher);
    await client.getCoin(mint);
    await client.getCoin(mint);
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("falls back to a recently cached value when the API fails", async () => {
    let now = 1000;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(coin())).mockRejectedValue(new Error("network down"));
    const client = new HttpPumpFunClient(fetcher, { now: () => now, cacheMs: 5, staleMs: 30000, retries: 0 });
    const first = await client.getCoin(mint);
    now = 1010;
    await expect(client.getCoin(mint)).resolves.toEqual(first);
  });
  it("surfaces timeout/network failure when no cached value exists", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("timeout"));
    await expect(new HttpPumpFunClient(fetcher, { retries: 0 }).getCoin(mint)).rejects.toThrow("temporarily unavailable");
  });
});
