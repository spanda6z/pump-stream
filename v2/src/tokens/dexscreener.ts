import { assertSolanaAddress } from "./validation.js";

export type TokenMarketSnapshot = {
  mintAddress: string;
  name: string | null;
  symbol: string | null;
  chainId: string;
  dexId: string;
  pairAddress: string;
  priceUsd: string | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  pairUrl: string | null;
  fetchedAt: string;
  source: "dexscreener";
};

type DexPair = {
  chainId?: unknown;
  dexId?: unknown;
  pairAddress?: unknown;
  url?: unknown;
  baseToken?: { address?: unknown; name?: unknown; symbol?: unknown };
  priceUsd?: unknown;
  marketCap?: unknown;
  fdv?: unknown;
  liquidity?: { usd?: unknown };
  volume?: { h24?: unknown };
};

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export class DexScreenerTokenProvider {
  constructor(
    private readonly fetcher: typeof fetch = fetch,
    private readonly timeoutMs = 8_000
  ) {}

  async lookup(mintInput: string): Promise<TokenMarketSnapshot> {
    const mintAddress = assertSolanaAddress(mintInput);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetcher(
        `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(mintAddress)}`,
        { headers: { accept: "application/json" }, signal: controller.signal }
      );
      if (!response.ok) throw new Error(`Token market lookup failed (HTTP ${response.status})`);
      const body: unknown = await response.json();
      if (!body || typeof body !== "object" || !("pairs" in body) || !Array.isArray(body.pairs)) {
        throw new Error("Token market provider returned an invalid response");
      }

      const pairs = (body.pairs as unknown[]).filter((entry): entry is DexPair =>
        !!entry && typeof entry === "object"
      ).filter(pair =>
        pair.chainId === "solana" &&
        typeof pair.pairAddress === "string" &&
        typeof pair.baseToken?.address === "string" &&
        pair.baseToken.address === mintAddress
      );
      if (pairs.length === 0) throw new Error("No Solana market pair found for this mint");

      pairs.sort((a, b) => (numeric(b.liquidity?.usd) ?? 0) - (numeric(a.liquidity?.usd) ?? 0));
      const pair = pairs[0]!;
      return {
        mintAddress,
        name: stringValue(pair.baseToken?.name),
        symbol: stringValue(pair.baseToken?.symbol),
        chainId: "solana",
        dexId: stringValue(pair.dexId) ?? "unknown",
        pairAddress: pair.pairAddress as string,
        priceUsd: stringValue(pair.priceUsd),
        marketCapUsd: numeric(pair.marketCap),
        fdvUsd: numeric(pair.fdv),
        liquidityUsd: numeric(pair.liquidity?.usd),
        volume24hUsd: numeric(pair.volume?.h24),
        pairUrl: stringValue(pair.url),
        fetchedAt: new Date().toISOString(),
        source: "dexscreener"
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
