import { describe, expect, it } from "vitest";
import { formatPaymentInvoice } from "../src/telegram/payment-handler.js";

describe("Telegram payment invoice", () => {
  it("shows the fixed SOL amount, address and expiry without exposing internal IDs", () => {
    const text = formatPaymentInvoice({
      paymentId: "internal-payment-id",
      orderId: "internal-order-id",
      depositAddress: "So11111111111111111111111111111111111111112",
      amountLamports: "1000000000",
      expiresAt: new Date("2026-01-01T12:15:00.000Z"),
      status: "pending"
    });
    expect(text).toContain("Amount: 1 SOL");
    expect(text).toContain("So11111111111111111111111111111111111111112");
    expect(text).toContain("2026-01-01 12:15:00 UTC");
    expect(text).toContain("Only confirmed on-chain transfers count");
    expect(text).not.toContain("internal-payment-id");
    expect(text).not.toContain("internal-order-id");
  });
});
