export type PaymentStatus =
  | "pending" | "partial" | "detected" | "confirmed" | "overpaid"
  | "expired" | "refund_pending" | "refunded" | "failed";

const edges: Record<PaymentStatus, PaymentStatus[]> = {
  pending: ["partial", "detected", "confirmed", "overpaid", "expired", "failed"],
  partial: ["partial", "detected", "confirmed", "overpaid", "expired", "refund_pending"],
  detected: ["confirmed", "partial", "overpaid", "failed"],
  confirmed: ["refund_pending"], overpaid: ["refund_pending"], expired: ["refund_pending"],
  refund_pending: ["refunded", "failed"], refunded: [], failed: ["refund_pending"]
};

export function transitionPayment(from: PaymentStatus, to: PaymentStatus, g: {
  requiredLamports?: bigint; receivedLamports?: bigint; chainConfirmed?: boolean; invoiceStillOpen?: boolean;
} = {}): PaymentStatus {
  if (!edges[from].includes(to)) throw new Error(`Invalid payment transition: ${from} -> ${to}`);
  if (to === "partial" && g.invoiceStillOpen !== true) throw new Error("Top-up only accepted before invoice expiry");
  if (to === "confirmed" || to === "overpaid") {
    if (!g.chainConfirmed) throw new Error("On-chain confirmation required");
    if (g.requiredLamports === undefined || g.receivedLamports === undefined) throw new Error("Payment amounts required");
    if (g.receivedLamports < g.requiredLamports) throw new Error("Payment underpaid");
    if (to === "confirmed" && g.receivedLamports !== g.requiredLamports) throw new Error("Excess must be classified as overpaid");
    if (to === "overpaid" && g.receivedLamports <= g.requiredLamports) throw new Error("Overpayment threshold not met");
  }
  return to;
}
