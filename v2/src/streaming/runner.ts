import type { Readable } from "node:stream";
import type { Pool } from "pg";
import { decryptRtmpUrl } from "../verification/rtmp-credentials.js";
import { startFfmpeg, type FfmpegConfig } from "./ffmpeg.js";

export interface RtmpPublisher {
  /** Implement with a maintained RTMP client; never log url or stream bytes. */
  publish(url: string, flv: Readable, signal: AbortSignal): Promise<void>;
}

export interface StreamSecretStore {
  /** Fetches encrypted credential envelope for one active stream only. */
  getEncryptedCredential(streamId: string): Promise<string>;
  /** Deletes the encrypted credential after stream termination. */
  deleteCredential(streamId: string): Promise<void>;
}

export type StreamRunInput = {
  pool: Pool;
  streamId: string;
  orderId: string;
  mediaPath: string;
  overlayTextPath: string;
  encryptionKey: string;
  secretStore: StreamSecretStore;
  publisher: RtmpPublisher;
  ffmpeg?: Omit<FfmpegConfig, "inputPath" | "overlayTextPath">;
  tokenPageUrl: string;
};

export async function runStream(input: StreamRunInput): Promise<void> {
  const control = await input.pool.query(
    "SELECT enabled FROM system_controls WHERE control_key='streaming_enabled'"
  );
  if (!control.rowCount || control.rows[0].enabled !== true) throw new Error("Streaming is disabled by admin");

  const stream = await input.pool.query(
    "SELECT status FROM streams WHERE id=$1 AND order_id=$2", [input.streamId, input.orderId]
  );
  if (!stream.rowCount || !["preflight", "starting"].includes(stream.rows[0].status))
    throw new Error("Stream is not ready to start");

  const encrypted = await input.secretStore.getEncryptedCredential(input.streamId);
  const rtmpUrl = decryptRtmpUrl(encrypted, input.encryptionKey);
  const controller = new AbortController();
  const ffmpeg = startFfmpeg({
    ...input.ffmpeg,
    inputPath: input.mediaPath,
    overlayTextPath: input.overlayTextPath
  });
  try {
    await input.pool.query(
      "UPDATE streams SET status='starting',worker_id=$2,token_page_url=$3,updated_at=now() WHERE id=$1",
      [input.streamId, process.env.WORKER_ID ?? "worker", input.tokenPageUrl]
    );
    await input.publisher.publish(rtmpUrl, ffmpeg.output, controller.signal);
    const exit = await ffmpeg.onExit;
    if (exit.code !== 0) throw new Error("FFmpeg exited unexpectedly");
  } finally {
    controller.abort();
    await ffmpeg.stop();
    // Delete the secret even on failure. A retry must request fresh credentials.
    await input.secretStore.deleteCredential(input.streamId);
  }
}
