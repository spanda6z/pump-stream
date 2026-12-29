import { Markup, type Context, type Telegraf } from "telegraf";
import type { Pool } from "pg";
import { DexScreenerTokenProvider, type TokenMarketSnapshot } from "../tokens/dexscreener.js";
import { PostgresTelegramSessionStore } from "./session-store.js";
import { encryptRtmpUrl } from "../verification/rtmp-credentials.js";
import type { PendingRtmpCredentialVault } from "../verification/rtmp-vault.js";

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
  tokens = new DexScreenerTokenProvider(),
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
    await ctx.reply("Send the Solana token mint address to look up its public market metadata.");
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
      const token = await tokens.lookup(mint);
      await sessions.save(userId, {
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
      step: vault ? "rtmp_url" : "idle",
      data: { confirmedToken: token }
    }, session.version);
    if (vault) {
      await ctx.reply("📡 Send your Pump.fun RTMP URL (starts with rtmps:// or rtmp://).");
    } else {
      await ctx.reply(
        "Token confirmed. No order has been created yet. RTMP credential collection is unavailable until a managed secret-store adapter is configured."
      );
    }
  });
}
