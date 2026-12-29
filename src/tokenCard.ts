import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';

const POLL_MS = 15_000;
const pollers = new Map<number, NodeJS.Timeout>();

export const statsDir = config.dataDir;
export const statsName = (orderId: number) => `stats_${orderId}.txt`;
const statsPath = (orderId: number) => path.join(statsDir, statsName(orderId));

interface Pair {
  chainId: string;
  baseToken: { address: string; symbol: string };
  priceUsd?: string;
  marketCap?: number;
  fdv?: number;
  priceChange?: { h24?: number };
  liquidity?: { usd?: number };
}

interface DexScreenerResponse {
  pairs?: Pair[] | null;
}

/** Atomic write: FFmpeg re-reads this file every frame and must never see a partial one. */
function writeCard(orderId: number, text: string): void {
  fs.mkdirSync(statsDir, { recursive: true });
  const tmp = `${statsPath(orderId)}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, statsPath(orderId));
}

export function formatPrice(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return 'n/a';
  if (value >= 1) return `$${value.toFixed(2)}`;
  const decimals = Math.min(18, Math.ceil(-Math.log10(value)) + 3);
  return `$${value.toFixed(decimals)}`;
}

export function formatUsd(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 'n/a';
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
}

function formatChange(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return 'n/a';
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
}

async function refreshCard(orderId: number, tokenAddress: string): Promise<void> {
  try {
    const response = await fetch(
      `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(tokenAddress)}`,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) },
    );
    if (!response.ok) throw new Error(`DexScreener returned HTTP ${response.status}`);

    const payload = await response.json() as DexScreenerResponse;
    const pair = (payload.pairs ?? [])
      .filter((item) => item.chainId === 'solana' && item.baseToken.address === tokenAddress)
      .sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];

    if (!pair) {
      writeCard(orderId, `TOKEN: ${tokenAddress}\nWaiting for market data...`);
      return;
    }

    const price = Number(pair.priceUsd);
    const marketCap = pair.marketCap ?? pair.fdv;
    const symbol = pair.baseToken.symbol.replace(/[\r\n]/g, '').slice(0, 12);
    writeCard(
      orderId,
      [
        `${symbol}  |  ${formatPrice(price)}`,
        `MC: ${formatUsd(marketCap)}  |  24H: ${formatChange(pair.priceChange?.h24)}`,
        `LIQ: ${formatUsd(pair.liquidity?.usd)}`,
      ].join('\n'),
    );
  } catch (error) {
    console.warn(`[token card ${orderId}] ${(error as Error).message}`);
    // Keep the last good card on transient API errors.
    if (!fs.existsSync(statsPath(orderId))) {
      writeCard(orderId, 'TOKEN DATA\nMarket data temporarily unavailable');
    }
  }
}

export function startTokenCard(orderId: number, tokenAddress: string): void {
  stopTokenCard(orderId);
  writeCard(orderId, 'Loading live token data...');
  void refreshCard(orderId, tokenAddress);
  const timer = setInterval(() => {
    void refreshCard(orderId, tokenAddress);
  }, POLL_MS);
  pollers.set(orderId, timer);
}

export function stopTokenCard(orderId: number): void {
  const timer = pollers.get(orderId);
  if (timer) clearInterval(timer);
  pollers.delete(orderId);
  try {
    fs.rmSync(statsPath(orderId), { force: true });
    fs.rmSync(`${statsPath(orderId)}.tmp`, { force: true });
  } catch (error) {
    console.warn(`[token card ${orderId}] cleanup failed: ${(error as Error).message}`);
  }
}
