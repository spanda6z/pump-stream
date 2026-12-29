export type StreamStatus =
  | "scheduled" | "preflight" | "starting" | "live" | "reconnecting"
  | "paused" | "stopping" | "completed" | "stopped" | "failed";

const edges: Record<StreamStatus, StreamStatus[]> = {
  scheduled: ["preflight", "stopped", "failed"],
  preflight: ["starting", "failed", "stopped"],
  starting: ["live", "failed", "stopped"],
  live: ["reconnecting", "paused", "stopping", "completed", "failed"],
  reconnecting: ["live", "paused", "failed", "stopping"],
  paused: ["live", "reconnecting", "stopping", "failed"],
  stopping: ["stopped", "completed", "failed"],
  completed: [], stopped: [], failed: ["preflight", "stopping"]
};

export function transitionStream(from: StreamStatus, to: StreamStatus, g: {
  paymentConfirmed?: boolean; preflightPassed?: boolean; rtmpHealthy?: boolean; retryable?: boolean;
} = {}): StreamStatus {
  if (!edges[from].includes(to)) throw new Error(`Invalid stream transition: ${from} -> ${to}`);
  if (from === "scheduled" && to === "preflight" && !g.paymentConfirmed) throw new Error("Payment required");
  if (to === "starting" && !g.preflightPassed) throw new Error("Preflight must pass");
  if (to === "live" && !g.rtmpHealthy) throw new Error("Healthy RTMP required");
  if (from === "failed" && to === "preflight" && !g.retryable) throw new Error("Retry not authorized");
  return to;
}

export function applyHeartbeat(remaining: number, elapsed: number, status: StreamStatus): number {
  if (!Number.isInteger(remaining) || remaining < 0 || !Number.isInteger(elapsed) || elapsed < 0) {
    throw new Error("Time values must be non-negative integers");
  }
  return status === "live" ? Math.max(0, remaining - elapsed) : remaining;
}
