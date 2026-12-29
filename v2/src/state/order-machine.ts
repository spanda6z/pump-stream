export type OrderStatus =
  | "draft" | "awaiting_token_confirmation" | "awaiting_creator_verification"
  | "awaiting_content" | "awaiting_moderation" | "awaiting_quote_confirmation"
  | "awaiting_payment" | "payment_confirming" | "queued" | "starting"
  | "live" | "paused" | "stopping" | "completed" | "cancelled"
  | "expired" | "failed" | "refund_pending" | "refunded";

const edges: Record<OrderStatus, OrderStatus[]> = {
  draft: ["awaiting_token_confirmation", "cancelled"],
  awaiting_token_confirmation: ["awaiting_creator_verification", "cancelled"],
  awaiting_creator_verification: ["awaiting_content", "cancelled"],
  awaiting_content: ["awaiting_moderation", "cancelled"],
  awaiting_moderation: ["awaiting_content", "awaiting_quote_confirmation", "cancelled"],
  awaiting_quote_confirmation: ["awaiting_payment", "awaiting_content", "cancelled"],
  awaiting_payment: ["payment_confirming", "expired", "cancelled"],
  payment_confirming: ["awaiting_payment", "queued", "refund_pending", "expired"],
  queued: ["starting", "cancelled", "refund_pending"],
  starting: ["live", "failed", "refund_pending"],
  live: ["paused", "stopping", "completed", "failed"],
  paused: ["live", "stopping", "failed"],
  stopping: ["completed", "failed"],
  completed: [], cancelled: ["refund_pending"], expired: ["refund_pending"],
  failed: ["starting", "refund_pending"], refund_pending: ["refunded"], refunded: []
};

export function transitionOrder(from: OrderStatus, to: OrderStatus, g: {
  tokenValidated?: boolean; creatorWalletVerified?: boolean; contentApproved?: boolean;
  quoteAccepted?: boolean; paymentConfirmed?: boolean; refundEligible?: boolean; retryable?: boolean;
} = {}): OrderStatus {
  if (!edges[from].includes(to)) throw new Error(`Invalid order transition: ${from} -> ${to}`);
  if (to === "awaiting_creator_verification" && !g.tokenValidated) throw new Error("Token must be validated");
  if (from === "awaiting_creator_verification" && to === "awaiting_content" && !g.creatorWalletVerified) throw new Error("Creator wallet signature required");
  if (to === "awaiting_quote_confirmation" && !g.contentApproved) throw new Error("Content must be approved");
  if (to === "awaiting_payment" && !g.quoteAccepted) throw new Error("Quote must be accepted");
  if (to === "queued" && !g.paymentConfirmed) throw new Error("Confirmed payment required");
  if (to === "refund_pending" && !g.refundEligible) throw new Error("Refund eligibility required");
  if (from === "failed" && to === "starting" && !g.retryable) throw new Error("Retry not authorized");
  return to;
}
