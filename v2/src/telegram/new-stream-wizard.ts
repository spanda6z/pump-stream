import { Markup, type Context, type Telegraf } from "telegraf";
import type { Pool } from "pg";
import { DexScreenerTokenProvider, type TokenMarketSnapshot } from "../tokens/dexscreener.js";
import { PostgresTelegramSessionStore, type TelegramSession } from "./session-store.js";

function userLabel(token: TokenMarketSnapshot): string {
  return [token.name, token.symbol ? `($${token.symbol})` : null].filter(Boolean).join(" ") || "Unknown token";
}

export function formatTokenPreview(token: TokenMarketSnapshot): string {
  const money = (value: number | null) => value == null
    ? "Unavailable"
    : `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  return [
    "Token lookup",
    "",
    `Name: ${userLabel(token)}`,
    `Mint: ${token.mintAddress}`,
    `Price: ${token.priceUsd ? `$${token.priceUsd}` : "Unavailable"}`,
    `Market cap: ${money(token.marketCapUsd)}`,
    `24h volume: ${money(token.volume24hUsd)}`,
    `Liquidity: ${money(token.liquidityUsd)}`,
    "",
    "Market data is provided by DexScreener and may be delayed. Confirm that the mint address is correct."
  ].join("\n");
}

async function resolveUser(pool: Pool, telegramId: number): Promise<string> {
  const result = await pool.query(
    "SELECT id FROM users WHERE telegram_id=$1 AND status='active'",
    [String(telegramId)]
  );
  if (!result.rowCount) throw new Error("Active PumpStream account not found");
  return String(result.rows[0].id);
}

export function registerNewStreamWizard(
  bot: Telegraf<Context>,
  pool: Pool,
  tokens = new DexScreenerTokenProvider()
): void {
  const sessions = new PostgresTelegramSessionStore(pool);

  bot.action("v2:new", async ctx => {
    await ctx.answerCbQuery();
    const userId = await resolveUser(pool, ctx.from!.id);
    const current = await sessions.load(userId);
    await sessions.save(userId, {
      step: "token_mint", activeOrderId: null, data: {}, version: current.version
    }, current.version);
    await ctx.reply("Send the Solana token mint address to look up its public market metadata.");
  });

  bot.on("text", async ctx => {
    if (!ctx.chat || ctx.chat.type !== "private") return;
    const userId = await resolveUser(pool, ctx.from!.id);
    const session = await sessions.load(userId);
    if (session.step !== "token_mint") return;

    const mint = ctx.message.text.trim();
    try {
      const token = await tokens.lookup(mint);
      const saved = await sessions.save(userId, {
        ...session,
        step: "token_confirm",
        data: { mintAddress: token.mintAddress, snapshot: token }
      }, session.version);
      await ctx.reply(formatTokenPreview(token), Markup.inlineKeyboard([
        [Markup.button.callback("Confirm token", "v2:token:confirm")],
        [Markup.button.callback("Enter another mint", "v2:new")]
      ]));
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Token lookup failed";
      await ctx.reply(`I couldn't validate that mint: ${reason}. Send another Solana mint address to retry.`);
    }
  });

  bot.action("v2:token:confirm", async ctx => {
    await ctx.answerCbQuery();
    const userId = await resolveUser(pool, ctx.from!.id);
    const session = await sessions.load(userId);
    if (session.step !== "token_confirm" || !session.data.snapshot) {
      return ctx.reply("There is no token awaiting confirmation. Start a new stream to try again.");
    }
    const token = session.data.snapshot as TokenMarketSnapshot;
    await sessions.save(userId, {
      ...session,
      step: "idle",
      data: { confirmedToken: token }
    }, session.version);
    await ctx.reply(
      "Token confirmed. No order has been created yet. The next step is securely collecting and storing your RTMP credential; that step is not enabled until the secret-storage and Telegram message-deletion pipeline is connected."
    );
  });
}
