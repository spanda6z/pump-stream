import { ChildProcess, spawn } from 'node:child_process';
import { config } from './config';
import { closeOrder, decryptSecret, getOrder, Order, ordersByStatus, updateOrder } from './db';
import { startTokenCard, statsDir, statsName, stopTokenCard } from './tokenCard';

const RESTART_MS = 3000;
const STALL_MS = 30_000;
const MAX_FAILED_CONNECTS = 20;

interface Worker {
  proc?: ChildProcess;
  restart?: NodeJS.Timeout;
  expiry?: NodeJS.Timeout;
  stall?: NodeJS.Timeout;
  failures: number;
  stopping: boolean;
}

const workers = new Map<number, Worker>();
let notify: (order: Order, message: string) => void = () => {};
export function onStreamEvent(fn: typeof notify): void { notify = fn; }
export const isRunning = (orderId: number) => workers.has(orderId);

export function buildArgs(order: Order, target: string): string[] {
  const filters = [
    'scale=720:1280:force_original_aspect_ratio=decrease',
    'pad=720:1280:(ow-iw)/2:(oh-ih)/2:black',
    'setsar=1', 'fps=30', 'format=yuv420p',
  ];
  if (order.token_ca) {
    // Relative textfile (cwd = statsDir) avoids filtergraph path escaping. expansion=none keeps "%" literal.
    filters.push(
      `drawtext=fontfile=${config.fontFile}:textfile=${statsName(order.id)}:reload=1:expansion=none` +
      ':fontcolor=white:fontsize=34:line_spacing=12:box=1:boxcolor=black@0.65:boxborderw=22' +
      ':x=(w-text_w)/2:y=h-text_h-110',
    );
  }
  const args = [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats',
    '-re', '-stream_loop', '-1', '-protocol_whitelist', 'file', '-f', 'mov', '-i', order.video_path!,
  ];
  // RTMP platforms generally expect audio; add silence for muted screen recordings.
  if (!order.has_audio) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
  args.push(
    '-map', '0:v:0', '-map', order.has_audio ? '0:a:0' : '1:a:0',
    '-vf', filters.join(','),
    '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '2500k', '-maxrate', '2500k', '-bufsize', '5000k',
    '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
    '-f', 'flv', target,
  );
  return args;
}

function armExpiry(orderId: number, worker: Worker, expiresAt: number): void {
  clearTimeout(worker.expiry);
  worker.expiry = setTimeout(() => {
    const order = getOrder(orderId);
    stopStream(orderId);
    closeOrder(orderId, 'COMPLETED');
    if (order) notify(order, `⏱ Order #${orderId}: your package has ended. The stream is off and your files were deleted.`);
  }, Math.max(0, expiresAt - Date.now()));
}

function launch(orderId: number, worker: Worker): void {
  const order = getOrder(orderId);
  if (worker.stopping || !order?.video_path || !order.rtmp_url || !order.stream_key_enc) return;

  const key = decryptSecret(order.stream_key_enc);
  const target = `${order.rtmp_url.replace(/\/+$/, '')}/${key}`;
  const redact = (text: string) => text.split(key).join('[redacted]');

  const proc = spawn('ffmpeg', buildArgs(order, target), { cwd: statsDir, stdio: ['ignore', 'pipe', 'pipe'] });
  worker.proc = proc;
  let live = false;
  let lastFrame = 0;
  let errorTail = '';

  const watch = () => {
    clearTimeout(worker.stall);
    worker.stall = setTimeout(() => proc.kill('SIGKILL'), STALL_MS);
  };
  watch();

  proc.stdout!.on('data', (chunk: Buffer) => {
    const frames = [...chunk.toString().matchAll(/^frame=\s*(\d+)/gm)];
    const frame = frames.length ? Number(frames[frames.length - 1][1]) : 0;
    if (frame <= lastFrame) return;
    lastFrame = frame;
    watch();
    if (live) return;
    live = true;
    worker.failures = 0;
    // The paid time starts only once video is really flowing.
    const current = getOrder(orderId)!;
    if (!current.expires_at) {
      const expiresAt = Date.now() + current.duration_sec * 1000;
      updateOrder(orderId, { status: 'STREAMING', expires_at: expiresAt });
      armExpiry(orderId, worker, expiresAt);
      notify(current, `🔴 Order #${orderId} is LIVE. Check your Pump.fun page. Manage it with /my_streams.`);
    }
  });
  proc.stderr!.on('data', (chunk: Buffer) => { errorTail = (errorTail + chunk.toString()).slice(-1500); });

  let handled = false;
  const ended = (reason: string) => {
    if (handled) return;
    handled = true;
    clearTimeout(worker.stall);
    if (worker.proc !== proc || worker.stopping) return; // deliberate stop or replacement
    console.warn(`[stream ${orderId}] ffmpeg exited (${reason}): ${redact(errorTail).trim()}`);
    if (!live) worker.failures++;

    const current = getOrder(orderId);
    if (!current) return;
    if (!current.expires_at && worker.failures >= MAX_FAILED_CONNECTS) {
      stopStream(orderId);
      notify(current, `⚠️ Order #${orderId}: could not connect to the RTMP server. Your paid time has not started. ` +
        'Open /my_streams, update the RTMP details and tap Start.');
      return;
    }
    if (worker.failures === 5) {
      notify(current, `⚠️ Order #${orderId}: the stream keeps dropping. Check your stream key in /my_streams.`);
    }
    worker.restart = setTimeout(() => launch(orderId, worker), RESTART_MS);
  };
  proc.on('error', (err) => ended(err.message));
  proc.on('close', (code, signal) => ended(`code ${code ?? signal}`));
}

export function startStream(orderId: number): void {
  const order = getOrder(orderId);
  if (!order || workers.has(orderId) || !['PAID', 'STREAMING'].includes(order.status)) return;
  if (order.expires_at && order.expires_at <= Date.now()) {
    closeOrder(orderId, 'COMPLETED');
    stopTokenCard(orderId);
    notify(order, `⏱ Order #${orderId}: your package ended.`);
    return;
  }
  const worker: Worker = { failures: 0, stopping: false };
  workers.set(orderId, worker);
  if (order.token_ca) startTokenCard(orderId, order.token_ca);
  if (order.expires_at) armExpiry(orderId, worker, order.expires_at);
  launch(orderId, worker);
}

/** Stops the processes and timers only; the caller decides the order's final status. */
export function stopStream(orderId: number): void {
  const worker = workers.get(orderId);
  if (worker) {
    worker.stopping = true;
    clearTimeout(worker.restart);
    clearTimeout(worker.expiry);
    clearTimeout(worker.stall);
    worker.proc?.kill('SIGKILL');
    workers.delete(orderId);
  }
  stopTokenCard(orderId);
}

/** Restart FFmpeg with the latest video / RTMP settings. */
export function restartStream(orderId: number): void {
  stopStream(orderId);
  startStream(orderId);
}

export function resumeStreams(): void {
  for (const order of ordersByStatus('PAID', 'STREAMING')) startStream(order.id);
}

export function shutdownStreams(): void {
  for (const id of [...workers.keys()]) stopStream(id);
}
