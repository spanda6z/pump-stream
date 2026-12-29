import type { Readable } from "node:stream";
import type { Pool } from "pg";
import { decryptRtmpUrl } from "../verification/rtmp-credentials.js";
import { startFfmpeg, type FfmpegConfig } from "./ffmpeg.js";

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

export async function runStream(input: StreamRunInput): Promise<void> {
  const control = await input.pool.query(
    "SELECT enabled FROM system_controls WHERE control_key='streaming_enabled'"
  );
  if (!control.rowCount || control.rows[0].enabled !== true) throw new Error("Streaming is disabled by admin");
  const stream = await input.pool.query(
    "SELECT status FROM streams WHERE id=$1 AND order_id=$2 FOR UPDATE", [input.streamId, input.orderId]
  );
  if (!stream.rowCount || !["preflight", "starting"].includes(stream.rows[0].status))
    throw new Error("Stream is not ready to start");

  const encrypted = await input.secretStore.getEncryptedCredential(input.streamId);
  const rtmpUrl = decryptRtmpUrl(encrypted, input.encryptionKey);
  const controller = new AbortController();
  let ffmpeg: ReturnType<typeof startFfmpeg> | undefined;
  let connected = false;
  try {
    await input.pool.query(
      "UPDATE streams SET status='starting',worker_id=$2,token_page_url=$3,updated_at=now() WHERE id=$1",
      [input.streamId, process.env.WORKER_ID ?? "worker", input.tokenPageUrl]
    );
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
      "INSERT INTO stream_events(stream_id,event_type) VALUES ($1,'stream_completed')", [input.streamId]
    );
  } catch (error) {
    await input.pool.query(
      "UPDATE streams SET status='failed',stop_reason='worker_failure',updated_at=now() WHERE id=$1 AND status NOT IN ('completed','stopped')",
      [input.streamId]
    );
    await input.pool.query(
      "INSERT INTO stream_events(stream_id,event_type,details) VALUES ($1,'stream_failed',$2::jsonb)",
      [input.streamId, JSON.stringify({ reason: "worker_failure" })]
    );
    throw error;
  } finally {
    controller.abort();
    if (ffmpeg) await ffmpeg.stop();
    await input.secretStore.deleteCredential(input.streamId);
  }
}
