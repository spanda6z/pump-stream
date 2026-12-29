import { describe, expect, it } from "vitest";
import { renderOverlayText } from "../src/streaming/overlay.js";
import { transitionStream, applyHeartbeat } from "../src/state/stream-machine.js";

describe("live stats overlay", () => {
  it("renders price, market cap, holders and volume", () => {
    const text = renderOverlayText({ priceUsd: 0.12, marketCapUsd: 120000, holders: 345, volume24hUsd: 4500 });
    expect(text).toContain("Price:");
    expect(text).toContain("Market cap:");
    expect(text).toContain("Holders: 345");
    expect(text).toContain("24h volume:");
  });
  it("uses the fallback for missing stats", () => {
    expect(renderOverlayText({ priceUsd: null, marketCapUsd: null, holders: null, volume24hUsd: null }))
      .toContain("Stats temporarily unavailable");
  });
});

describe("stream lifecycle policy", () => {
  it("requires confirmed payment and healthy RTMP before live", () => {
    expect(() => transitionStream("scheduled", "preflight")).toThrow();
    expect(() => transitionStream("starting", "live", { rtmpHealthy: false })).toThrow();
    expect(transitionStream("starting", "live", { rtmpHealthy: true })).toBe("live");
  });
  it("does not bill reconnect downtime", () => {
    expect(applyHeartbeat(3600, 60, "live")).toBe(3540);
    expect(applyHeartbeat(3600, 60, "reconnecting")).toBe(3600);
  });
});
