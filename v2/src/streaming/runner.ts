import type { Readable } from "node:stream";
import type { Pool } from "pg";
import { decryptRtmpUrl } from "../verification/rtmp-credentials.js";
import { startFfmpeg, type FfmpegConfig } from "./ffmpeg.js";
import { assertStartGate } from "./start-guard.js";

export interface RtmpPublisher {
  /** Resolve on RTMP handshake; continue piping until aborted or the publisher fails. Never log URL/bytes. */
  publish(url: string, flv: Readable, signal: AbortSignal, onConnected: () => Promise<void>): Promise<void>;
}
export interface StreamSecretStore {
  getEncryptedCredential(streamId: string): Promise<string>;
  deleteCredential(streamId: string): Promise<void>;
}
export type StreamRunInput = {
  pool: Pool; streamId: string; orderId: string; mediaPath: string;
  overlayTextPath: string; encryptionKey: string; secretStore: StreamSecretStore;
  publisher: RtmpPublisher; ffmpeg?: Omit<FfmpegConfig, "inputPath" | "overlayTextPath">;
  tokenPageUrl: string;
};

/** Claim under row locks. Only preflight can be claimed, so a second worker cannot race a starting worker. */
async function claimStream(input: StreamRunInput): Promise<void> {
  const client = await input.pool.connect();
  try {
    await client.query("BEGIN");
    const control = await client.query(
      "SELECT enabled FROM system_controls WHERE control_key='streaming_enabled' FOR SHARE"
    );
    const found = await client.query(
      `SELECT s.status AS stream_status,o.status AS order_status,p.status AS payment_status
         FROM streams s JOIN orders o ON o.id=s.order_id
         JOIN payments p ON p.order_id=o.id
        WHERE s.id=$1 AND s.order_id=$2
        FOR UPDATE OF s,o,p`,
      [input.streamId,input.orderId]
    );
    if (!found.rowCount) throw new Error("Paid stream record not found");
    assertStartGate({
      streamStatus: found.rows[0].stream_status,
      orderStatus: found.rows[0].order_status,
      paymentStatus: found.rows[0].payment_status,
      streamingEnabled: control.rowCount === 1 && control.rows[0].enabled === true
    });
    const claimed = await client.query(
      `UPDATE streams SET status='starting',worker_id=$3,token_page_url=$4,updated_at=now()
         WHERE id=$1 AND order_id=$2 AND status='preflight' RETURNING id`,
      [input.streamId,input.orderId,process.env.WORKER_ID ?? "worker",input.tokenPageUrl]
    );
    if (claimed.rowCount !== 1) throw new Error("Stream was already claimed or is not startable");
    await client.query(
      "UPDATE orders SET status='starting',updated_at=now() WHERE id=$1 AND status='queued'",
      [input.orderId]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function runStream(input: StreamRunInput): Promise<void> {
  // Gate failures are not worker failures and must not delete credentials or mark orders failed.
  await claimStream(input);
  const controller = new AbortController();
  let ffmpeg: ReturnType<typeof startFfmpeg> | undefined;
  let connected = false;
  try {
    const encrypted = await input.secretStore.getEncryptedCredential(input.streamId);
    const rtmpUrl = decryptRtmpUrl(encrypted, input.encryptionKey);
    ffmpeg = startFfmpeg({
      ...input.ffmpeg, inputPath: input.mediaPath, overlayTextPath: input.overlayTextPath
    });
    await input.publisher.publish(rtmpUrl, ffmpeg.output, controller.signal, async () => {
      if (connected) return;
      const result = await input.pool.query(
        "UPDATE streams SET status='live',started_at=COALESCE(started_at,now()),last_heartbeat_at=now(),updated_at=now() WHERE id=$1 AND status='starting'",
        [input.streamId]
      );
      if (result.rowCount !== 1) throw new Error("Could not mark stream live");
      await input.pool.query(
        "UPDATE orders SET status='live',updated_at=now() WHERE id=$1 AND status='starting'", [input.orderId]
      );
      await input.pool.query(
        "INSERT INTO stream_events(stream_id,event_type,details) VALUES ($1,'rtmp_connected',$2::jsonb)",
        [input.streamId, JSON.stringify({ connected: true })]
      );
      connected = true;
    });
    if (!connected) throw new Error("RTMP publisher ended before connection was confirmed");
    const exit = await ffmpeg.onExit;
    if (exit.code !== 0) throw new Error("FFmpeg exited unexpectedly");
    await input.pool.query(
      "UPDATE streams SET status='completed',ended_at=now(),updated_at=now() WHERE id=$1 AND status IN ('live','stopping')",
      [input.streamId]
    );
    await input.pool.query(
      "UPDATE orders SET status='completed',updated_at=now() WHERE id=$1 AND status IN ('live','stopping')",
      [input.orderId]
    );
    await input.pool.query(
      "INSERT INTO stream_events(stream_id,event_type) VALUES ($1,'stream_completed')", [input.streamId]
    );
  } catch (error) {
    await input.pool.query(
      "UPDATE streams SET status='failed',stop_reason='worker_failure',updated_at=now() WHERE id=$1 AND status NOT IN ('completed','stopped')",
      [input.streamId]
    ).catch(() => undefined);
    await input.pool.query(
      "UPDATE orders SET status='failed',updated_at=now() WHERE id=$1 AND status IN ('starting','live')",
      [input.orderId]
    ).catch(() => undefined);
    await input.pool.query(
      "INSERT INTO stream_events(stream_id,event_type,details) VALUES ($1,'stream_failed',$2::jsonb)",
      [input.streamId, JSON.stringify({ reason: "worker_failure" })]
    ).catch(() => undefined);
    throw error;
  } finally {
    controller.abort();
    if (ffmpeg) await ffmpeg.stop().catch(() => undefined);
    await input.secretStore.deleteCredential(input.streamId).catch(() => undefined);
  }
}
