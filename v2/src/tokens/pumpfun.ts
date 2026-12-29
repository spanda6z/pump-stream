import { assertSolanaAddress } from "./validation.js";

export interface PumpFunCoin {
  mint: string;
  name: string;
  symbol: string;
  creator: string;
  usdMarketCap: number | null;
  complete: boolean;
  lastTradeTimestamp: number | null;
  fetchedAt: number;
  source: "pump.fun";
}

export interface PumpFunClient {
  getCoin(mint: string): Promise<PumpFunCoin>;
}

interface CoinApiResponse {
  mint?: unknown; name?: unknown; symbol?: unknown; creator?: unknown;
  usd_market_cap?: unknown; complete?: unknown; last_trade_timestamp?: unknown;
}

interface CacheEntry { value: PumpFunCoin; freshUntil: number; staleUntil: number }

export class PumpFunApiError extends Error {
  constructor(message: string, readonly retryable = false) { super(message); this.name = "PumpFunApiError"; }
}

export function parsePumpFunMint(input: string): string {
  const value = input.trim();
  if (!value) throw new Error("Token address is required");
  if (/^https?:\/\//i.test(value)) {
    let url: URL;
    try { url = new URL(value); } catch { throw new Error("Invalid Pump.fun coin link"); }
    if (url.protocol !== "https:" || !["pump.fun", "www.pump.fun"].includes(url.hostname.toLowerCase())) {
      throw new Error("Use a pump.fun/coin/<mint> link or a raw Solana mint address");
    }
    const match = url.pathname.match(/^\/coin\/([^/]+)\/?$/);
    if (!match) throw new Error("Pump.fun link must use /coin/<mint>");
    return assertSolanaAddress(decodeURIComponent(match[1]!));
  }
  return assertSolanaAddress(value);
}

function finiteNumber(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseCoin(raw: unknown, requestedMint: string, now: number): PumpFunCoin {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new PumpFunApiError("Pump.fun returned an invalid coin response");
  const data = raw as CoinApiResponse;
  if (typeof data.mint !== "string" || data.mint !== requestedMint) throw new PumpFunApiError("Pump.fun response mint does not match the requested mint");
  if (typeof data.creator !== "string" || !data.creator.trim()) throw new PumpFunApiError("Pump.fun coin response is missing its creator wallet");
  const creator = assertSolanaAddress(data.creator);
  if (typeof data.name !== "string" || typeof data.symbol !== "string" || typeof data.complete !== "boolean") {
    throw new PumpFunApiError("Pump.fun returned incomplete coin metadata");
  }
  return {
    mint: requestedMint, name: data.name, symbol: data.symbol, creator,
    usdMarketCap: finiteNumber(data.usd_market_cap), complete: data.complete,
    lastTradeTimestamp: finiteNumber(data.last_trade_timestamp), fetchedAt: now, source: "pump.fun"
  };
}

export class HttpPumpFunClient implements PumpFunClient {
  private readonly cache = new Map<string, CacheEntry>();
  constructor(
    private readonly fetcher: typeof fetch = fetch,
    private readonly options: { timeoutMs?: number; retries?: number; cacheMs?: number; staleMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}
  ) {}

  async getCoin(input: string): Promise<PumpFunCoin> {
    const mint = parsePumpFunMint(input);
    const now = (this.options.now ?? Date.now)();
    const cached = this.cache.get(mint);
    if (cached && now < cached.freshUntil) return cached.value;
    let lastError: unknown;
    const retries = this.options.retries ?? 2;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const response = await this.fetcher(`https://frontend-api-v3.pump.fun/coins-v2/${mint}`, {
          method: "GET", headers: { accept: "application/json" },
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 5000)
        });
        if (response.status === 404) throw new PumpFunApiError("Pump.fun token was not found");
        if (!response.ok) throw new PumpFunApiError(`Pump.fun API returned HTTP ${response.status}`, response.status >= 500 || response.status === 429);
        let body: unknown;
        try { body = await response.json(); } catch { throw new PumpFunApiError("Pump.fun returned invalid JSON", true); }
        const coin = parseCoin(body, mint, (this.options.now ?? Date.now)());
        const storedAt = (this.options.now ?? Date.now)();
        this.cache.set(mint, { value: coin, freshUntil: storedAt + (this.options.cacheMs ?? 5000), staleUntil: storedAt + (this.options.staleMs ?? 30000) });
        return coin;
      } catch (error) {
        lastError = error;
        const retryable = error instanceof PumpFunApiError ? error.retryable : true;
        if (!retryable || attempt >= retries) break;
        await (this.options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(250 * (2 ** attempt));
      }
    }
    const failedAt = (this.options.now ?? Date.now)();
    if (cached && failedAt < cached.staleUntil) return cached.value;
    if (lastError instanceof PumpFunApiError) throw lastError;
    throw new PumpFunApiError("Pump.fun token data is temporarily unavailable", true);
  }
}
