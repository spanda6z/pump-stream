import { describe, expect, it } from "vitest";
import { transitionOrder } from "../src/state/order-machine.js";
import { transitionPayment } from "../src/state/payment-machine.js";
import { applyHeartbeat, transitionStream } from "../src/state/stream-machine.js";

describe("order machine", () => {
  it("requires token validation", () => expect(() => transitionOrder("awaiting_token_confirmation", "awaiting_creator_verification")).toThrow(/Token/));
  
  it("requires creator wallet verification before content", () => {\n    expect(() => transitionOrder("awaiting_creator_verification", "awaiting_content")).toThrow(/Creator wallet/);\n    expect(transitionOrder("awaiting_creator_verification", "awaiting_content", {creatorVerified:true})).toBe("awaiting_content");\n  });\n  it("blocks unpaid queueing", () => expect(() => transitionOrder("payment_confirming", "queued")).toThrow(/payment/));
  it("allows paid queueing", () => expect(transitionOrder("payment_confirming", "queued", {paymentConfirmed:true})).toBe("queued"));
  it("blocks skipped states", () => expect(() => transitionOrder("awaiting_token_confirmation", "awaiting_content")).toThrow(/Invalid/));
});

describe("payment machine", () => {
  it("rejects underpayment", () => expect(() => transitionPayment("detected", "confirmed", {chainConfirmed:true, requiredLamports:1000n, receivedLamports:900n})).toThrow(/underpaid/));
  it("requires chain confirmation", () => expect(() => transitionPayment("detected", "confirmed", {requiredLamports:1000n, receivedLamports:1000n})).toThrow(/On-chain/));
  it("accepts exact confirmed payment", () => expect(transitionPayment("detected", "confirmed", {chainConfirmed:true, requiredLamports:1000n, receivedLamports:1000n})).toBe("confirmed"));
  it("classifies overpayment", () => expect(transitionPayment("detected", "overpaid", {chainConfirmed:true, requiredLamports:1000n, receivedLamports:1001n})).toBe("overpaid"));
  it("rejects top-up after expiry", () => expect(() => transitionPayment("pending", "partial", {invoiceStillOpen:false})).toThrow(/expiry/));
});

describe("stream machine", () => {
  it("requires payment before preflight", () => expect(() => transitionStream("scheduled", "preflight")).toThrow(/Payment/));
  it("requires healthy RTMP before live", () => expect(() => transitionStream("starting", "live")).toThrow(/RTMP/));
  it("bills only live time", () => {
    expect(applyHeartbeat(3600, 120, "live")).toBe(3480);
    expect(applyHeartbeat(3600, 120, "reconnecting")).toBe(3600);
    expect(applyHeartbeat(3600, 120, "paused")).toBe(3600);
  });
  it("never makes time negative", () => expect(applyHeartbeat(30, 60, "live")).toBe(0));
});
