import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config, PACKAGES, PackageId } from './config';

export type Status =
  | 'DRAFT' | 'AWAITING_PAYMENT' | 'PAID' | 'STREAMING'
  | 'COMPLETED' | 'STOPPED' | 'CANCELLED' | 'EXPIRED';

export type Step = 'media' | 'ca' | 'rtmp' | 'key' | 'done';

export interface Order {
  id: number;
  user_id: number;
  chat_id: number;
  package_id: PackageId;
  price_lamports: number;
  duration_sec: number;
  status: Status;
  step: Step;
  video_path: string | null;
  has_audio: number;
  token_ca: string | null;
  rtmp_url: string | null;
  stream_key_enc: string | null;
  reference: string | null;
  signature: string | null;
  payment_deadline: number | null;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
}

const db = new Database(path.join(config.dataDir, 'bot.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  package_id TEXT NOT NULL,
  price_lamports INTEGER NOT NULL,
  duration_sec INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  step TEXT NOT NULL DEFAULT 'media',
  video_path TEXT,
  has_audio INTEGER NOT NULL DEFAULT 0,
  token_ca TEXT,
  rtmp_url TEXT,
  stream_key_enc TEXT,
  reference TEXT UNIQUE,
  signature TEXT UNIQUE,
  payment_deadline INTEGER,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE TABLE IF NOT EXISTS sessions (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

/* ---------- stream key encryption (AES-256-GCM) ---------- */
const aesKey = crypto.scryptSync(config.encryptionSecret, 'pumpstream-v1', 32);

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function decryptSecret(encoded: string): string {
  const raw = Buffer.from(encoded, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

/* ---------- orders ---------- */
export function getOrder(id: number): Order | undefined {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as Order | undefined;
}

export function createOrder(userId: number, chatId: number, packageId: PackageId): Order {
  const pkg = PACKAGES[packageId];
  const now = Date.now();
  const result = db.prepare(
    `INSERT INTO orders (user_id, chat_id, package_id, price_lamports, duration_sec, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(userId, chatId, packageId, Math.round(pkg.lamports), pkg.seconds, now, now);
  return getOrder(Number(result.lastInsertRowid))!;
}

const UPDATABLE = new Set([
  'status', 'step', 'video_path', 'has_audio', 'token_ca', 'rtmp_url', 'stream_key_enc',
  'reference', 'payment_deadline', 'expires_at',
]);

export function updateOrder(id: number, fields: Partial<Order>): void {
  const entries = Object.entries(fields).filter(([k]) => UPDATABLE.has(k));
  if (!entries.length) return;
  const set = entries.map(([k]) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE orders SET ${set}, updated_at = ? WHERE id = ?`)
    .run(...entries.map(([, v]) => v ?? null), Date.now(), id);
}

/** Atomic and replay-safe: one signature can pay for exactly one order, and only once. */
export function markPaid(id: number, signature: string): boolean {
  try {
    const r = db.prepare(
      `UPDATE orders SET status = 'PAID', signature = ?, updated_at = ?
       WHERE id = ? AND status = 'AWAITING_PAYMENT'`,
    ).run(signature, Date.now(), id);
    return r.changes === 1;
  } catch (err) {
    if (String(err).includes('UNIQUE')) return false;
    throw err;
  }
}

export function ordersByStatus(...statuses: Status[]): Order[] {
  const marks = statuses.map(() => '?').join(',');
  return db.prepare(`SELECT * FROM orders WHERE status IN (${marks}) ORDER BY id`).all(...statuses) as Order[];
}

export function userOrders(userId: number): Order[] {
  return db.prepare(
    `SELECT * FROM orders WHERE user_id = ? AND status IN ('AWAITING_PAYMENT','PAID','STREAMING') ORDER BY id DESC`,
  ).all(userId) as Order[];
}

/** Paid, live, and recently-invoiced orders all hold a server slot. */
export function reservedSlots(): number {
  const row = db.prepare(
    `SELECT COUNT(*) AS n FROM orders WHERE status IN ('PAID','STREAMING')
     OR (status = 'AWAITING_PAYMENT' AND payment_deadline > ?)`,
  ).get(Date.now()) as { n: number };
  return row.n;
}

export function removeFile(file: string | null | undefined): void {
  if (file) fs.rmSync(file, { force: true });
}

/** Ends an order, deletes its video and wipes its stream key. */
export function closeOrder(id: number, status: 'COMPLETED' | 'STOPPED' | 'CANCELLED' | 'EXPIRED'): void {
  removeFile(getOrder(id)?.video_path);
  updateOrder(id, { status, video_path: null, stream_key_enc: null });
}

export function purgeStale(): void {
  const cutoff = Date.now() - 24 * 3600 * 1000;
  for (const o of ordersByStatus('DRAFT', 'AWAITING_PAYMENT')) {
    if (o.updated_at < cutoff) closeOrder(o.id, 'EXPIRED');
  }
}

export function adminStats() {
  const counts = db.prepare('SELECT status, COUNT(*) AS n FROM orders GROUP BY status').all() as
    { status: Status; n: number }[];
  const revenue = db.prepare(
    'SELECT COALESCE(SUM(price_lamports), 0) AS total, COUNT(*) AS n FROM orders WHERE signature IS NOT NULL',
  ).get() as { total: number; n: number };
  return { counts, revenueLamports: revenue.total, paidOrders: revenue.n };
}

/* ---------- persistent Telegraf session store ---------- */
export const sessionStore = {
  get<T>(key: string): T | undefined {
    const row = db.prepare('SELECT value FROM sessions WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : undefined;
  },
  set<T>(key: string, value: T): void {
    db.prepare('INSERT INTO sessions (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  },
  delete(key: string): void {
    db.prepare('DELETE FROM sessions WHERE key = ?').run(key);
  },
};

export function closeDb(): void {
  db.close();
}
