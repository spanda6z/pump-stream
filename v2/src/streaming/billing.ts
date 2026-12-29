import type { Pool } from "pg";
import type { StreamStatus } from "../state/stream-machine.js";

export function calculateHeartbeat(input: {
  elapsedSeconds: number; remainingSeconds: number; liveSeconds: number; downtimeSeconds: number;
  status: StreamStatus;
}) {
  const { elapsedSeconds: elapsed, remainingSeconds: remaining, liveSeconds, downtimeSeconds, status } = input;
  if (![elapsed, remaining, liveSeconds, downtimeSeconds].every(Number.isSafeInteger) ||
      elapsed < 0 || remaining < 0 || liveSeconds < 0 || downtimeSeconds < 0) {
    throw new Error("Heartbeat counters must be non-negative safe integers");
  }
  if (status === "live") {
    const billed = Math.min(remaining, elapsed);
    return { remainingSeconds: remaining - billed, liveSeconds: liveSeconds + billed, downtimeSeconds };
  }
  if (status === "reconnecting" || status === "paused") {
    return { remainingSeconds: remaining, liveSeconds, downtimeSeconds: downtimeSeconds + elapsed };
  }
  return { remainingSeconds: remaining, liveSeconds, downtimeSeconds };
}

/** Persist worker heartbeat and bill only confirmed live intervals under a row lock. */
export async function recordStreamHeartbeat(pool: Pool, streamId: string, now = new Date()) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT status,remaining_seconds,live_seconds,downtime_seconds,last_heartbeat_at FROM streams WHERE id=$1 FOR UPDATE",
      [streamId]
    );
    if (!found.rowCount) throw new Error("Stream not found");
    const row = found.rows[0];
    const previous = row.last_heartbeat_at ? new Date(row.last_heartbeat_at).getTime() : now.getTime();
    const elapsed = Math.max(0, Math.min(120, Math.floor((now.getTime() - previous) / 1000)));
    const next = calculateHeartbeat({
      elapsedSeconds: elapsed, remainingSeconds: row.remaining_seconds,
      liveSeconds: row.live_seconds, downtimeSeconds: row.downtime_seconds,
      status: row.status as StreamStatus
    });
    const exhausted = next.remainingSeconds === 0 && row.status === "live";
    await client.query(
      "UPDATE streams SET remaining_seconds=$2,live_seconds=$3,downtime_seconds=$4,last_heartbeat_at=$5,status=CASE WHEN $6 THEN 'stopping'::stream_status ELSE status END,updated_at=$5 WHERE id=$1",
      [streamId,next.remainingSeconds,next.liveSeconds,next.downtimeSeconds,now,exhausted]
    );
    await client.query(
      "INSERT INTO stream_events(stream_id,event_type,duration_seconds,details) VALUES ($1,'heartbeat',$2,$3::jsonb)",
      [streamId,elapsed,JSON.stringify({ status: row.status, billedSeconds: row.status === "live" ? Math.min(Number(row.remaining_seconds),elapsed) : 0 })]
    );
    await client.query("COMMIT");
    return { ...next, stopRequired: exhausted };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
