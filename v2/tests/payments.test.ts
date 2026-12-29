import { describe, expect, it } from "vitest";
import { STREAM_PRICE_LAMPORTS, INVOICE_TTL_MS } from "../src/payments/invoice.js";
import { applyObservedTransfer } from "../src/payments/ledger.js";
import { transitionPayment } from "../src/state/payment-machine.js";

describe("payment policy", () => {
  it("uses an exact one SOL quote and 15 minute invoice", () => {
    expect(STREAM_PRICE_LAMPORTS).toBe(1_000_000_000n);
    expect(INVOICE_TTL_MS).toBe(900_000);
  });
  it("allows top-up only while the invoice is open", () => {
    expect(() => transitionPayment("partial", "partial", { invoiceStillOpen: true })).not.toThrow();
    expect(() => transitionPayment("partial", "partial", { invoiceStillOpen: false })).toThrow();
  });
  it("requires chain confirmation and exact amount classification", () => {
    expect(() => transitionPayment("pending", "confirmed", {
      requiredLamports: 1_000_000_000n, receivedLamports: 1_000_000_000n
    })).toThrow();
    expect(transitionPayment("pending", "confirmed", {
      chainConfirmed: true, requiredLamports: 1_000_000_000n, receivedLamports: 1_000_000_000n
    })).toBe("confirmed");
    expect(transitionPayment("pending", "overpaid", {
      chainConfirmed: true, requiredLamports: 1_000_000_000n, receivedLamports: 1_000_000_001n
    })).toBe("overpaid");
  });
});

describe("payment ledger", () => {
  it("requires positive, confirmed observations before touching the ledger", async () => {
    const pool = {} as any;
    await expect(applyObservedTransfer(pool, "p", {
      signature: "sig", amountLamports: 1n, slot: 1n, chainConfirmed: false
    })).rejects.toThrow("Transfer is not confirmed");
    await expect(applyObservedTransfer(pool, "p", {
      signature: "sig", amountLamports: 0n, slot: 1n, chainConfirmed: true
    })).rejects.toThrow("positive");
  });
});
