import { rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type OverlayStats = {
  priceUsd: number | null;
  marketCapUsd: number | null;
  holders: number | null;
  volume24hUsd: number | null;
};

const money = (value: number | null): string =>
  value === null || !Number.isFinite(value) ? "Stats temporarily unavailable" :
  value >= 1 ? "$" + value.toLocaleString("en-US", { maximumFractionDigits: 4 }) :
  "$" + value.toPrecision(4);

export function renderOverlayText(stats: OverlayStats): string {
  const lines = [
    "PUMPSTREAM LIVE",
    "Price: " + money(stats.priceUsd),
    "Market cap: " + money(stats.marketCapUsd),
    "Holders: " + (Number.isInteger(stats.holders) && (stats.holders ?? -1) >= 0 ? stats.holders : "Stats temporarily unavailable"),
    "24h volume: " + money(stats.volume24hUsd)
  ];
  return lines.join("\\n");
}

/** Atomic replace so FFmpeg never reads a partially written overlay file. */
export async function writeOverlayText(filePath: string, stats: OverlayStats): Promise<void> {
  const directory = path.dirname(filePath);
  const temporary = path.join(directory, "." + path.basename(filePath) + "." + process.pid + ".tmp");
  await writeFile(temporary, renderOverlayText(stats), { encoding: "utf8", mode: 0o600 });
  await rename(temporary, filePath);
}
