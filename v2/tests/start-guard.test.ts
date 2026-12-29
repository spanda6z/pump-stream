import { describe, expect, it } from "vitest";
import { assertStartGate } from "../src/streaming/start-guard.js";

const base = {
  streamStatus: "preflight" as const,
  orderStatus: "queued",
  paymentStatus: "confirmed",
  streamingEnabled: true
};

describe("stream start gate", () => {
  it("allows a paid stream when admin streaming is enabled", () => {
    expect(() => assertStartGate(base)).not.toThrow();
  });
  it("rejects pending and partial payments", () => {
    expect(() => assertStartGate({ ...base, paymentStatus: "pending" })).toThrow("Confirmed payment required");
    expect(() => assertStartGate({ ...base, paymentStatus: "partial" })).toThrow("Confirmed payment required");
  });
  it("rejects when the admin kill switch is off", () => {
    expect(() => assertStartGate({ ...base, streamingEnabled: false })).toThrow("disabled by admin");
  });
  it("rejects orders outside the queue", () => {
    expect(() => assertStartGate({ ...base, orderStatus: "awaiting_payment" })).toThrow("not queued");
  });
  it("rejects streams outside preflight/start", () => {
    expect(() => assertStartGate({ ...base, streamStatus: "completed" })).toThrow("not ready");
  });
});
