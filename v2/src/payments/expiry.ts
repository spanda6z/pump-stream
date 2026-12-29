import type { Pool } from "pg";

/** Expires invoices atomically; late deposits are reconciled separately and never activate an order. */
export async function expireInvoices(pool: Pool, now = new Date()): Promise<number> {
  const result = await pool.query(
    `WITH expired AS (
       UPDATE payments SET status='expired',updated_at=$1
        WHERE status IN ('pending','partial','detected') AND expires_at <= $1
        RETURNING id,order_id
     ), orders_expired AS (
       UPDATE orders o SET status='expired',updated_at=$1
        FROM expired e WHERE o.id=e.order_id AND o.status IN ('awaiting_payment','payment_confirming')
        RETURNING o.id
     )
     INSERT INTO outbox_events(event_type,aggregate_type,aggregate_id,payload)
       SELECT 'payment.invoice_expired','payment',e.id,jsonb_build_object('paymentId',e.id,'orderId',e.order_id)
       FROM expired e
     RETURNING aggregate_id`,
    [now]
  );
  return result.rowCount ?? 0;
}
