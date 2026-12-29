import type { StreamStatus } from "../state/stream-machine.js";

export type StartGateInput = {
  streamStatus: StreamStatus;
  orderStatus: string;
  paymentStatus: string;
  streamingEnabled: boolean;
};

/** Pure guard shared by the worker and tests; RTMP possession is not token ownership. */
export function assertStartGate(input: StartGateInput): void {
  if (!input.streamingEnabled) throw new Error("Streaming is disabled by admin");
  if (input.paymentStatus !== "confirmed" && input.paymentStatus !== "overpaid")
    throw new Error("Confirmed payment required before stream start");
  if (input.orderStatus !== "queued" && input.orderStatus !== "starting")
    throw new Error("Order is not queued for streaming");
  if (input.streamStatus !== "preflight" && input.streamStatus !== "starting")
    throw new Error("Stream is not ready to start");
}
