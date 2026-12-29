import type { Pool } from "pg";

export const SOL_LAMPORTS = 1_000_000_000n;
export const STREAM_PRICE_LAMPORTS = SOL_LAMPORTS;
export const INVOICE_TTL_MS = 15 * 60 * 1000;

export interface DepositAddressProvider {
  /** Must be idempotent for orderId. Provider holds deposit-wallet keys outside this service. */
  createDepositAddress(input: { orderId: string; idempotencyKey: string; expiresAt: Date }): Promise<{
    depositId: string; address: string;
  }>;
}

export interface Invoice {
  paymentId: string;
  orderId: string;
  depositAddress: string;
  amountLamports: string;
  expiresAt: Date;
  status: string;
}

export async function createInvoice(input: {
  pool: Pool;
  provider: DepositAddressProvider;
  orderId: string;
  idempotencyKey: string;
  now?: Date;
}): Promise<Invoice> {
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + INVOICE_TTL_MS);

  // Check first so retries don't provision a second address.
  const existing = await input.pool.query(
    `SELECT id, order_id, deposit_address, expected_amount_lamports, expires_at, status
       FROM payments WHERE order_id = $1`, [input.orderId]
  );
  if (existing.rowCount) return mapInvoice(existing.rows[0]);

  // Provider must persist this idempotency key and return the same address on retries.
  const deposit = await input.provider.createDepositAddress({
    orderId: input.orderId, idempotencyKey: input.idempotencyKey, expiresAt
  });

  const client = await input.pool.connect();
  try {
    await client.query("BEGIN");
    const order = await client.query(
      `SELECT id, status, quoted_amount_lamports, quote_expires_at
         FROM orders WHERE id = $1 FOR UPDATE`, [input.orderId]
    );
    if (!order.rowCount) throw new Error("Order not found");
    const row = order.rows[0];
    if (row.status !== "awaiting_payment") throw new Error("Order is not awaiting payment");
    if (row.quote_expires_at && new Date(row.quote_expires_at).getTime() <= now.getTime())
      throw new Error("Order quote has expired");
    const amount = row.quoted_amount_lamports == null
      ? STREAM_PRICE_LAMPORTS
      : BigInt(row.quoted_amount_lamports);
    if (amount !== STREAM_PRICE_LAMPORTS) throw new Error("V2 fixed price must be exactly 1 SOL");

    const inserted = await client.query(
      `INSERT INTO payments
        (order_id,status,custody_provider,provider_deposit_id,deposit_address,
         expected_amount_lamports,expires_at,provider_idempotency_key)
       VALUES ($1,'pending','managed',$2,$3,$4,$5,$6)
       ON CONFLICT (order_id) DO NOTHING
       RETURNING id,order_id,deposit_address,expected_amount_lamports,expires_at,status`,
      [input.orderId, deposit.depositId, deposit.address, amount.toString(), expiresAt, input.idempotencyKey]
    );
    let result = inserted.rows[0];
    if (!result) {
      const raced = await client.query(
        `SELECT id,order_id,deposit_address,expected_amount_lamports,expires_at,status
           FROM payments WHERE order_id = $1`, [input.orderId]
      );
      if (!raced.rowCount) throw new Error("Invoice creation race; retry safely");
      result = raced.rows[0];
    }
    await client.query("COMMIT");
    return mapInvoice(result);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function mapInvoice(row: any): Invoice {
  return {
    paymentId: row.id, orderId: row.order_id, depositAddress: row.deposit_address,
    amountLamports: String(row.expected_amount_lamports),
    expiresAt: new Date(row.expires_at), status: row.status
  };
}
