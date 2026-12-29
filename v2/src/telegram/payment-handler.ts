import { Markup, type Context, type Telegraf } from "telegraf";
import type { Pool } from "pg";
import { createInvoice, type DepositAddressProvider, type Invoice } from "../payments/invoice.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function formatPaymentInvoice(invoice: Invoice): string {
  const expires = invoice.expiresAt.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
  return [
    "Payment invoice",
    "",
    "Amount: 1 SOL",
    `Deposit address: ${invoice.depositAddress}`,
    `Expires: ${expires}`,
    "",
    "Send exactly 1 SOL to this address before the invoice expires.",
    "Only confirmed on-chain transfers count. Do not send tokens or NFTs.",
    "Payment detection is handled by the payment monitor."
  ].join("\n");
}

/** Registers an owner-scoped invoice action. The custody adapter must be configured by the host. */
export function registerPaymentHandler(
  bot: Telegraf<Context>,
  pool: Pool,
  provider: DepositAddressProvider
): void {
  bot.action(/^v2:pay:([0-9a-f-]{36})$/i, async ctx => {
    await ctx.answerCbQuery();
    const orderId = ctx.match[1]!;
    if (!UUID.test(orderId)) return ctx.reply("Invalid order reference.");

    const user = await pool.query(
      "SELECT id FROM users WHERE telegram_id=$1 AND status='active'",
      [String(ctx.from!.id)]
    );
    if (!user.rowCount) return ctx.reply("Account not found.");
    const ownerId = String(user.rows[0].id);

    const order = await pool.query(
      "SELECT id,status,quoted_amount_lamports,quote_expires_at FROM orders WHERE id=$1 AND user_id=$2",
      [orderId, ownerId]
    );
    if (!order.rowCount) return ctx.reply("Order not found.");
    if (order.rows[0].status !== "awaiting_payment") return ctx.reply("This order is not ready for payment.");
    if (order.rows[0].quote_expires_at && new Date(order.rows[0].quote_expires_at).getTime() <= Date.now())
      return ctx.reply("This payment quote has expired. Please restart the order.");

    try {
      const invoice = await createInvoice({
        pool,
        provider,
        orderId,
        idempotencyKey: `pumpstream:order:${orderId}`
      });
      await ctx.reply(formatPaymentInvoice(invoice), Markup.inlineKeyboard([
        [Markup.button.callback("Refresh invoice", `v2:pay:${orderId}`)]
      ]));
    } catch (error) {
      console.error("[telegram-payment] invoice creation failed:", error instanceof Error ? error.name : "unknown_error");
      await ctx.reply("Unable to create the payment invoice right now. Please try again shortly.");
    }
  });
}
