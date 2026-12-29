import { Markup, type Context, type Telegraf } from "telegraf";
import type { Pool } from "pg";
import { HttpPumpFunClient, parsePumpFunMint, PumpFunApiError, type PumpFunCoin } from "../tokens/pumpfun.js";
import { PostgresTelegramSessionStore } from "./session-store.js";
import { encryptRtmpUrl } from "../verification/rtmp-credentials.js";
import type { PendingRtmpCredentialVault } from "../verification/rtmp-vault.js";

export function formatTokenPreview(token: PumpFunCoin): string {
  const marketCap = token.usdMarketCap == null
    ? "Unavailable"
    : `$${token.usdMarketCap.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  return [
    "Token lookup",
    "",
    `Name: ${token.name}`,
    `Ticker: $${token.symbol}`,
    `Mint: ${token.mint}`,
    `Market cap: ${marketCap}`,
    `Creator wallet: ${token.creator}`,
    `Stage: ${token.complete ? "Graduated" : "Bonding curve"}`,
    "",
    "Token data is provided by Pump.fun. Confirm that the mint address is correct."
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
  tokens = new HttpPumpFunClient(),
  vault?: PendingRtmpCredentialVault
): void {
  const sessions = new PostgresTelegramSessionStore(pool);

  bot.action("v2:new", async ctx => {
    await ctx.answerCbQuery();
    const userId = await resolveUser(pool, ctx.from!.id);
    if (vault) await vault.deletePendingCredential(userId).catch(() => undefined);
    const current = await sessions.load(userId);
    await sessions.save(userId, {
      step: "token_mint", activeOrderId: null, data: {}, version: current.version
    }, current.version);
    await ctx.reply("New Stream: Step 1 of 4. Paste your token's contract address or Pump.fun link. /cancel to stop.");
  });

  bot.on("text", async ctx => {
    if (!ctx.chat || ctx.chat.type !== "private") return;
    const userId = await resolveUser(pool, ctx.from!.id);
    const session = await sessions.load(userId);
    if (session.step === "rtmp_url" && vault) {
      const submittedUrl = ctx.message.text;
      try {
        await ctx.deleteMessage();
      } catch {
        await ctx.reply("For security, I couldn't delete that message. Please check that the bot can delete messages, then send the RTMP URL again.");
        return;
      }
      try {
        const encrypted = encryptRtmpUrl(submittedUrl);
        await vault.putPendingEncryptedCredential(userId, encrypted, 900);
        try {
          await sessions.save(userId, {
            ...session,
            step: "content",
            data: { ...session.data, rtmpCredentialPending: true }
          }, session.version);
        } catch (error) {
          await vault.deletePendingCredential(userId).catch(() => undefined);
          throw error;
        }
        await ctx.reply("RTMP credential received. The message containing it was deleted. Your credential is held temporarily in the configured secret store; continue with your stream content.");
      } catch {
        await vault.deletePendingCredential(userId).catch(() => undefined);
        await ctx.reply("I couldn't validate or securely store that RTMP URL. Please send a valid RTMP URL again. The submitted message was deleted.");
      }
      return;
    }

    if (session.step !== "token_mint") return;

    const mint = ctx.message.text.trim();
    try {
      const normalizedMint = parsePumpFunMint(mint);
      const token = await tokens.getCoin(normalizedMint);
      await sessions.save(userId, {
        ...session,
        step: "token_confirm",
        data: { mintAddress: token.mint, snapshot: token }
      }, session.version);
      await ctx.reply(formatTokenPreview(token), Markup.inlineKeyboard([
        [Markup.button.callback("Confirm token", "v2:token:confirm")],
        [Markup.button.callback("Enter another mint", "v2:new")]
      ]));
    } catch (error) {
      const invalidInput = !(error instanceof PumpFunApiError);
      await ctx.reply(invalidInput
        ? "That doesn't look like a valid Pump.fun token address. Check it and send it again."
        : "Pump.fun token data is temporarily unavailable. Please try again shortly.");
    }
  });

  bot.action("v2:token:confirm", async ctx => {
    await ctx.answerCbQuery();
    const userId = await resolveUser(pool, ctx.from!.id);
    const session = await sessions.load(userId);
    if (session.step !== "token_confirm" || !session.data.snapshot) {
      return ctx.reply("There is no token awaiting confirmation. Start a new stream to try again.");
    }
    const token = session.data.snapshot as PumpFunCoin;
    await sessions.save(userId, {
      ...session,
      step: "idle",
      data: { confirmedToken: token }
    }, session.version);
    await ctx.reply(`Token confirmed: $${token.symbol}. Creator wallet: ${token.creator}. Creator signature verification is the next step; no stream order has been created yet.`);
  });
}
