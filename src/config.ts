import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

function positiveInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export const config = {
  botToken: required('BOT_TOKEN'),
  merchantWallet: required('MERCHANT_WALLET'),
  rpcUrl: required('SOLANA_RPC_URL'),
  adminId: Number(required('ADMIN_TELEGRAM_ID')),
  encryptionSecret: process.env.ENCRYPTION_SECRET?.trim() || required('BOT_TOKEN'),
  maxStreams: positiveInt('MAX_CONCURRENT_STREAMS', 4),
  maxVideoBytes: positiveInt('MAX_VIDEO_MB', 500) * 1024 * 1024,
  dataDir: path.resolve(process.env.DATA_DIR || 'data'),
  mediaDir: path.resolve(process.env.MEDIA_DIR || 'media'),
  fontFile: process.env.FONT_FILE || '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
};

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.mediaDir, { recursive: true });

export const LAMPORTS = 1_000_000_000;

export const PACKAGES = {
  h24: { label: '24 Hours Stream', seconds: 24 * 3600, lamports: 1.5 * LAMPORTS },
} as const;

export type PackageId = keyof typeof PACKAGES;
