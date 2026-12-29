import { Markup, Telegraf, type Context } from "telegraf";
import type { Pool } from "pg";
import { listUserStreams, getUserStreamDetail } from "../dashboard/queries.js";
import { PostgresTelegramSessionStore } from "./session-store.js";
import { registerNewStreamWizard } from "./new-stream-wizard.js";
import type { PendingRtmpCredentialVault } from "../verification/rtmp-vault.js";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function resolveUser(pool:Pool,telegramId:number,username?:string,name?:string) {
  const r=await pool.query(`INSERT INTO users(telegram_id,username,display_name) VALUES($1,$2,$3)
    ON CONFLICT(telegram_id) DO UPDATE SET username=EXCLUDED.username,display_name=EXCLUDED.display_name,updated_at=now()
    WHERE users.status='active' RETURNING id`,[String(telegramId),username??null,name??null]);
  if(!r.rowCount) throw new Error("This account cannot access PumpStream");
  return String(r.rows[0].id);
}
const status=(v:unknown)=>String(v??"unknown").replaceAll("_"," ");
export function registerTelegramHandlers(bot:Telegraf<Context>,pool:Pool,vault?:PendingRtmpCredentialVault) {
  const sessions=new PostgresTelegramSessionStore(pool);
  bot.use(async(ctx,next)=>{
    if(ctx.chat?.type==="private") return next();
    if(ctx.message||ctx.callbackQuery) await ctx.reply("Please use PumpStream in a private chat.");
  });
  registerNewStreamWizard(bot,pool,undefined,vault);
  bot.start(async ctx=>{
    const userId=await resolveUser(pool,ctx.from!.id,ctx.from!.username,[ctx.from!.first_name,ctx.from!.last_name].filter(Boolean).join(" "));
    if(vault) await vault.deletePendingCredential(userId).catch(()=>undefined);
    await sessions.clear(userId);
    await ctx.reply(
      "Welcome to PumpStream!\n\nStream a video on your Pump.fun token's livestream page, with live token stats displayed over the video.\n\nChoose an option below to get started:",
      Markup.inlineKeyboard([
        [Markup.button.callback("Start a New Stream","v2:new")],
        [Markup.button.callback("My Streams","v2:streams:0")]
      ])
    );
  });
  bot.action(/^v2:streams:(\d+)$/,async ctx=>{
    await ctx.answerCbQuery();
    const page=Number(ctx.match[1]);
    if(!Number.isSafeInteger(page)||page>10000) return ctx.reply("Invalid page.");
    const userId=await resolveUser(pool,ctx.from!.id,ctx.from!.username,[ctx.from!.first_name,ctx.from!.last_name].filter(Boolean).join(" "));
    const rows=await listUserStreams(pool,userId,{limit:10,offset:page*10});
    if(!rows.length) return ctx.reply("No streams found.");
    for(const row of rows) await ctx.reply(
      `Stream ${row.stream_id}\nToken: ${row.token_ticker??row.token_name??row.mint_address}\nStatus: ${status(row.status)}\nLive: ${row.live_seconds}s · Remaining: ${row.remaining_seconds}s`,
      Markup.inlineKeyboard([[Markup.button.callback("Details",`v2:detail:${row.stream_id}`)]])
    );
    if(rows.length===10) await ctx.reply("More streams",Markup.inlineKeyboard([
      [Markup.button.callback("Next page",`v2:streams:${page+1}`)]
    ]));
  });
  bot.action(/^v2:detail:(.+)$/,async ctx=>{
    await ctx.answerCbQuery();
    const id=ctx.match[1];
    if(!UUID.test(id)) return ctx.reply("Invalid stream reference.");
    const userId=await resolveUser(pool,ctx.from!.id,ctx.from!.username,[ctx.from!.first_name,ctx.from!.last_name].filter(Boolean).join(" "));
    const d=await getUserStreamDetail(pool,userId,id);
    if(!d) return ctx.reply("Stream not found.");
    await ctx.reply(`Stream ${d.stream_id}\nStatus: ${status(d.status)}\nStarted: ${d.started_at??"not started"}\nLive: ${d.live_seconds}s\nDowntime: ${d.downtime_seconds}s\nRemaining: ${d.remaining_seconds}s\nPayment: ${status(d.payment_status)}\nEvents: ${d.events.length}\nConfirmed transfers: ${d.transactions.length}`);
  });
  bot.command("my_streams",async ctx=>{
    const userId=await resolveUser(pool,ctx.from!.id,ctx.from!.username,[ctx.from!.first_name,ctx.from!.last_name].filter(Boolean).join(" "));
    const rows=await listUserStreams(pool,userId,{limit:10});
    if(!rows.length) return ctx.reply("No streams found.");
    for(const row of rows) await ctx.reply(`Stream ${row.stream_id}\nStatus: ${status(row.status)}\nRemaining: ${row.remaining_seconds}s`,
      Markup.inlineKeyboard([[Markup.button.callback("Details",`v2:detail:${row.stream_id}`)] ]));
  });
  bot.command("cancel",async ctx=>{
    const userId=await resolveUser(pool,ctx.from!.id,ctx.from!.username,[ctx.from!.first_name,ctx.from!.last_name].filter(Boolean).join(" "));
    if(vault) await vault.deletePendingCredential(userId).catch(()=>undefined);
    await sessions.clear(userId);
    await ctx.reply("Current setup session cleared. Existing paid streams are not changed.");
  });
  bot.catch(error=>console.error("[telegram] handler failed:",error instanceof Error?error.name:"unknown_error"));
}
