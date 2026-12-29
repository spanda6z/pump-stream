import type { OverlayStats } from "./overlay.js";
import { writeOverlayText } from "./overlay.js";

export interface TokenStatsProvider {
  getStats(mintAddress: string): Promise<OverlayStats>;
}

/** Refreshes token statistics every 10 seconds; provider failures render the required fallback. */
export async function runStatsPoller(input: {
  mintAddress: string;
  overlayTextPath: string;
  provider: TokenStatsProvider;
  signal: AbortSignal;
}): Promise<void> {
  while (!input.signal.aborted) {
    let stats: OverlayStats;
    try {
      stats = await input.provider.getStats(input.mintAddress);
    } catch {
      stats = { priceUsd: null, marketCapUsd: null, holders: null, volume24hUsd: null };
    }
    await writeOverlayText(input.overlayTextPath, stats);
    await wait(10_000, input.signal);
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}
