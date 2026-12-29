import type { Pool } from "pg";

export type DashboardStreamStatus = "scheduled" | "preflight" | "starting" | "live" | "reconnecting" | "paused" | "stopping" | "completed" | "stopped" | "failed";
export function parsePage(input: { limit?: number; offset?: number } = {}) {
  const limit = input.limit ?? 20;
  const offset = input.offset ?? 0;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("limit must be an integer from 1 to 100");
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) throw new Error("offset must be a non-negative safe integer");
  return { limit, offset };
}

/** User-scoped stream list; never accepts a Telegram ID as a database identity. */
export async function listUserStreams(pool: Pool, userId: string, page: { limit?: number; offset?: number } = {}) {
  const { limit, offset } = parsePage(page);
  const result = await pool.query(
    `SELECT s.id AS stream_id,s.status,s.started_at,s.ended_at,s.purchased_seconds,s.live_seconds,
            s.downtime_seconds,s.remaining_seconds,s.stop_reason,
            o.id AS order_id,o.status AS order_status,o.duration_seconds,
            t.mint_address,t.name AS token_name,t.ticker,
            p.status AS payment_status,p.expected_amount_lamports,p.received_amount_lamports
       FROM streams s
       JOIN orders o ON o.id=s.order_id
       JOIN tokens t ON t.id=o.token_id
       LEFT JOIN payments p ON p.order_id=o.id
      WHERE o.user_id=$1
      ORDER BY s.created_at DESC,s.id DESC
      LIMIT $2 OFFSET $3`,
    [userId, limit, offset]
  );
  return result.rows;
}

export async function getUserStreamDetail(pool: Pool, userId: string, streamId: string) {
  const result = await pool.query(
    `SELECT s.id AS stream_id,s.status,s.started_at,s.ended_at,s.purchased_seconds,s.live_seconds,
            s.downtime_seconds,s.remaining_seconds,s.stop_reason,s.token_page_url,
            o.id AS order_id,o.status AS order_status,o.duration_seconds,
            t.mint_address,t.name AS token_name,t.ticker,
            p.id AS payment_id,p.status AS payment_status,p.expected_amount_lamports,p.received_amount_lamports
       FROM streams s
       JOIN orders o ON o.id=s.order_id
       JOIN tokens t ON t.id=o.token_id
       LEFT JOIN payments p ON p.order_id=o.id
      WHERE s.id=$1 AND o.user_id=$2`,
    [streamId, userId]
  );
  if (!result.rowCount) return null;
  const row = result.rows[0];
  const events = await pool.query(
    "SELECT event_type,occurred_at,duration_seconds,details FROM stream_events WHERE stream_id=$1 ORDER BY occurred_at DESC LIMIT 100",
    [streamId]
  );
  const transactions = row.payment_id ? await pool.query(
    `SELECT signature,amount_lamports,slot,confirmation_status,block_time,confirmed_at
       FROM payment_transactions WHERE payment_id=$1 ORDER BY observed_at DESC`,
    [row.payment_id]
  ) : { rows: [] };
  return { ...row, events: events.rows, transactions: transactions.rows };
}
