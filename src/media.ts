import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { config } from './config';

/** Errors whose message is safe to show to the user. */
export class UserError extends Error {}

/* ---------- SSRF protection: users control these URLs ---------- */
const blocked = new net.BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) blocked.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [
  ['::', 127], ['64:ff9b::', 96], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(ip, bits, 'ipv6');

export function isPublicIp(ip: string): boolean {
  const family = net.isIP(ip);
  return family !== 0 && !blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

export async function assertPublicHost(hostname: string): Promise<void> {
  const host = hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host)
    ? [{ address: host }]
    : await dns.promises.lookup(host, { all: true }).catch(() => {
        throw new UserError('That host name does not resolve.');
      });
  if (!addresses.length || !addresses.every((a) => isPublicIp(a.address))) {
    throw new UserError('That address is not allowed.');
  }
}

/** DNS lookup that re-checks at connect time, which defeats DNS rebinding. */
const safeLookup = (hostname: string, options: any, callback: any): void => {
  dns.lookup(hostname, { ...options, all: true }, (err, result) => {
    const list = result as unknown as dns.LookupAddress[];
    if (err) return callback(err);
    if (!list.length || !list.every((a) => isPublicIp(a.address))) return callback(new Error('blocked address'));
    if (options?.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

/** Turns Dropbox / Google Drive share links into direct downloads. */
export function toDirectUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new UserError('That is not a valid link.');
  }
  if (url.hostname === 'drive.google.com') {
    const id = url.pathname.match(/\/file\/d\/([\w-]+)/)?.[1] ?? url.searchParams.get('id');
    if (id) {
      return new URL(`https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`);
    }
  }
  if (url.hostname === 'dropbox.com' || url.hostname === 'www.dropbox.com') url.searchParams.set('dl', '1');
  return url;
}

async function open(url: URL, signal: AbortSignal, redirects = 0): Promise<http.IncomingMessage> {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new UserError('Only http(s) links are supported.');
  await assertPublicHost(url.hostname);
  const client = url.protocol === 'https:' ? https : http;
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    client.get(url, { lookup: safeLookup, signal, headers: { 'user-agent': 'PumpStreamBot/1.0' } }, resolve)
      .on('error', reject);
  });
  const status = res.statusCode ?? 0;
  if (status >= 300 && status < 400 && res.headers.location) {
    res.resume();
    if (redirects >= 5) throw new UserError('Too many redirects.');
    return open(new URL(res.headers.location, url), signal, redirects + 1);
  }
  if (status !== 200) {
    res.resume();
    throw new UserError(`Download failed (HTTP ${status}). Is the link public?`);
  }
  return res;
}

export interface Probe { hasAudio: boolean; duration: number }

export async function probeVideo(file: string): Promise<Probe> {
  let out: string;
  try {
    // "-f mov" + file-only protocols: a disguised playlist cannot make FFmpeg fetch other resources.
    ({ stdout: out } = await promisify(execFile)('ffprobe', [
      '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov',
      '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file,
    ], { timeout: 30_000 }));
  } catch {
    throw new UserError('That file is not a readable MP4 video.');
  }
  const data = JSON.parse(out) as {
    streams?: { codec_type: string; width?: number; height?: number }[];
    format?: { duration?: string };
  };
  const video = data.streams?.find((s) => s.codec_type === 'video');
  const duration = Number(data.format?.duration);
  if (!video?.width || !video.height || !(duration >= 1)) {
    throw new UserError('The file needs a video stream at least 1 second long.');
  }
  if (video.width > 4096 || video.height > 4096) throw new UserError('Maximum resolution is 4096 pixels per side.');
  return { hasAudio: !!data.streams?.some((s) => s.codec_type === 'audio'), duration };
}

export async function downloadVideo(source: string, orderId: number): Promise<{ path: string } & Probe> {
  const url = toDirectUrl(source);
  const file = path.join(config.mediaDir, `order_${orderId}_${crypto.randomBytes(6).toString('hex')}.mp4`);
  const limitMb = Math.round(config.maxVideoBytes / 1048576);
  try {
    const res = await open(url, AbortSignal.timeout(15 * 60_000));
    if (String(res.headers['content-type']).includes('text/html')) {
      res.destroy();
      throw new UserError('That link returns a web page, not a video. Use a public direct-download link.');
    }
    if (Number(res.headers['content-length']) > config.maxVideoBytes) {
      res.destroy();
      throw new UserError(`Video is larger than ${limitMb} MB.`);
    }
    let size = 0;
    const limiter = new Transform({
      transform(chunk, _enc, done) {
        size += chunk.length;
        done(size > config.maxVideoBytes ? new UserError(`Video is larger than ${limitMb} MB.`) : null, chunk);
      },
    });
    await pipeline(res, limiter, fs.createWriteStream(file));
    return { path: file, ...(await probeVideo(file)) };
  } catch (err) {
    fs.rmSync(file, { force: true });
    if (err instanceof UserError) throw err;
    // Do not surface raw errors: a Telegram file URL contains the bot token.
    throw new UserError('Download failed. Check the link and try again.');
  }
}
