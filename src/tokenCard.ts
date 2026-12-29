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

/** Atomic write: FFmpeg re-reads this file every frame and must never see a partial one. */
function writeCard(orderId: number, text: string): void {
  const tmp = `${statsPath(orderId)}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, statsPath(orderId));
}

export function formatPrice(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return 'n/a';
  if (value >= 1) return `$${value.toFixed(2)}`;
  const decimals = Math.min(18, Math.ceil(-Math.log10(value)) + 3);
  return `$${value.toFixed(decimals)}`;
}

export function formatUsd(value: number | undefined): string {
  if (!value || !Number.isFinite(value)) return 'n/a';
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${value.to
