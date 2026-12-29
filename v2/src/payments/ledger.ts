import type { Pool } from "pg";

export type ObservedTransfer = {
  signature: string;
  amountLamports: bigint;
  slot: bigint;
  blockTime?: Date | null;
  chainConfirmed: boolean;
};

export type PaymentUpdate = {
  status: "pending" | "partial" | "detected" | "confirmed" | "overpaid" | "expired" | "refund_pending" | "refunded" | "failed";
  receivedLamports: bigint;
  requiredLamports: bigint;
  orderId: string;
};

/**
 * Applies a transfer exactly once. The caller must only pass a parsed, successful,
 * confirmed native-SOL transfer whose recipient is this invoice's deposit address.
 */
export async function applyObservedTransfer(
  pool: Pool, paymentId: string, transfer: ObservedTransfer, now = new Date()
): Promise<PaymentUpdate> {
  if (!transfer.chainConfirmed) throw new Error("Transfer is not confirmed");
  if (transfer.amountLamports <= 0n) throw new Error("Transfer amount must be positive");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT p.id,p.order_id,p.status,p.expected_amount_lamports,p.received_amount_lamports,
              p.expires_at
         FROM payments p WHERE p.id=$1 FOR UPDATE`, [paymentId]
    );
    if (!found.rowCount) throw new Error("Payment not found");
    const p = found.rows[0];
    const duplicate = await client.query(
      "SELECT id,payment_id FROM payment_transactions WHERE signature=$1", [transfer.signature]
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      return {
        status: p.status, receivedLamports: BigInt(p.received_amount_lamports),
        requiredLamports: BigInt(p.expected_amount_lamports), orderId: p.order_id
      };
    }

    await client.query(
      `INSERT INTO payment_transactions
        (payment_id,signature,amount_lamports,slot,confirmation_status,block_time,confirmed_at)
       VALUES ($1,$2,$3,$4,'confirmed',$5,$6)`,
      [paymentId, transfer.signature, transfer.amountLamports.toString(),
       transfer.slot.toString(), transfer.blockTime ?? null, now]
    );
    const received = BigInt(p.received_amount_lamports) + transfer.amountLamports;
    const required = BigInt(p.expected_amount_lamports);
    const expired = new Date(p.expires_at).getTime() <= now.getTime();
    let status: PaymentUpdate["status"];
    if (expired) status = "refund_pending";
    else if (received < required) status = "partial";
    else if (received === required) status = "confirmed";
    else status = "overpaid";

    await client.query(
      `UPDATE payments SET received_amount_lamports=$2,status=$3,
         detected_at=COALESCE(detected_at,$4),
         confirmed_at=CASE WHEN $3 IN ('confirmed','overpaid') THEN COALESCE(confirmed_at,$4) ELSE confirmed_at END,
         updated_at=$4 WHERE id=$1`,
      [paymentId, received.toString(), status, now]
    );
    if (status === "confirmed" || status === "overpaid") {
      await client.query(
        `UPDATE orders SET status='queued',updated_at=$2
           WHERE id=$1 AND status IN ('awaiting_payment','payment_confirming')`,
        [p.order_id, now]
      );
      await client.query(
        `INSERT INTO outbox_events(event_type,aggregate_type,aggregate_id,payload)
         VALUES ('payment.confirmed','order',$1,$2::jsonb)`,
        [p.order_id, JSON.stringify({ paymentId, receivedLamports: received.toString(), status })]
      );
      if (status === "overpaid") {
        await client.query(
          `INSERT INTO outbox_events(event_type,aggregate_type,aggregate_id,payload)
           VALUES ('payment.overpayment.refund_required','payment',$1,$2::jsonb)`,
          [paymentId, JSON.stringify({
            paymentId, excessLamports: (received - required).toString(),
            totalReceivedLamports: received.toString()
          })]
        );
      }
    } else if (status === "refund_pending") {
      await client.query(
        `INSERT INTO outbox_events(event_type,aggregate_type,aggregate_id,payload)
         VALUES ('payment.late_transfer.refund_required','payment',$1,$2::jsonb)`,
        [paymentId, JSON.stringify({ paymentId, signature: transfer.signature, amountLamports: received.toString() })]
      );
    }
    await client.query("COMMIT");
    return { status, receivedLamports: received, requiredLamports: required, orderId: p.order_id };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
