import { describe, expect, it, vi } from "vitest";
import { parsePage } from "../src/dashboard/queries.js";
import { setStreamingEnabled } from "../src/admin/service.js";

describe("dashboard pagination", () => {
  it("uses safe defaults and accepts bounded pages", () => {
    expect(parsePage()).toEqual({ limit: 20, offset: 0 });
    expect(parsePage({ limit: 100, offset: 25 })).toEqual({ limit: 100, offset: 25 });
  });
  it("rejects unsafe pagination", () => {
    expect(() => parsePage({ limit: 101 })).toThrow();
    expect(() => parsePage({ offset: -1 })).toThrow();
    expect(() => parsePage({ limit: 1.5 })).toThrow();
  });
});

describe("admin streaming control", () => {
  it("rejects non-admin before touching the database", async () => {
    const pool = { connect: vi.fn() } as never;
    await expect(setStreamingEnabled(pool, { id: "u1", type: "telegram_admin" }, async () => false,
      { enabled: false, reason: "maintenance" })).rejects.toThrow("Admin access denied");
    expect((pool as any).connect).not.toHaveBeenCalled();
  });
  it("validates the reason after authorization", async () => {
    const pool = { connect: vi.fn() } as never;
    await expect(setStreamingEnabled(pool, { id: "admin", type: "telegram_admin" }, async () => true,
      { enabled: false, reason: " " })).rejects.toThrow("reason must contain");
    expect((pool as any).connect).not.toHaveBeenCalled();
  });
});
