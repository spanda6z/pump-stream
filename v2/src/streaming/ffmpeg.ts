import { spawn, type ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";

export type FfmpegConfig = {
  binaryPath?: string;
  inputPath: string;
  overlayTextPath: string;
  width?: number;
  height?: number;
  fps?: number;
};

export type FfmpegSession = {
  output: Readable;
  stop(): Promise<void>;
  onExit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
};

/**
 * Transcodes the media to FLV on stdout. The RTMP URL is deliberately not passed
 * to FFmpeg (so it is not exposed in the process command line); a separate
 * publisher adapter receives it in memory and publishes the FLV byte stream.
 */
export function startFfmpeg(config: FfmpegConfig): FfmpegSession {
  const binary = config.binaryPath ?? "ffmpeg";
  const width = config.width ?? 1280;
  const height = config.height ?? 720;
  const fps = config.fps ?? 30;
  if (!Number.isInteger(width) || width < 320 || width > 3840 ||
      !Number.isInteger(height) || height < 240 || height > 2160 ||
      !Number.isInteger(fps) || fps < 1 || fps > 60) {
    throw new Error("Invalid FFmpeg output profile");
  }
  const overlayPath = escapeFilterPath(config.overlayTextPath);\n  const args = [
    "-hide_banner", "-nostdin", "-loglevel", "error", "-re",
    "-i", config.inputPath,
    "-vf", `drawtext=textfile='${overlayPath}':reload=1:fontcolor=white:fontsize=22:box=1:boxcolor=black@0.55:boxborderw=12:x=24:y=24`,
    "-r", String(fps), "-s", `${width}x${height}`,
    "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
    "-f", "flv", "pipe:1"
  ];
  const child = spawn(binary, args, {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  // Do not forward stderr: FFmpeg diagnostics may contain local paths or sensitive input metadata.
  child.stderr.resume();
  const onExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  return {
    output: child.stdout,
    onExit,
    stop: () => stopChild(child)
  };
}

function escapeFilterPath(value: string): string {\n  return value.replace(/\\\\/g, "\\\\\\\\").replace(/:/g, "\\\\:").replace(/\x27/g, "\\\\\x27").replace(/,/g, "\\\\,").replace(/\\[/g, "\\\\[").replace(/\\]/g, "\\\\]");\n}\n\nasync function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>(resolve => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 5_000);
    child.once("close", () => { clearTimeout(timer); resolve(); });
  });
}
