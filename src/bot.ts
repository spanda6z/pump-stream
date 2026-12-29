import QRCode from 'qrcode';
import { Context, Markup, session, Telegraf } from 'telegraf';
import { message } from 'telegraf/filters';
import { config, LAMPORTS, PACKAGES, PackageId } from './config';
import {
  adminStats, closeDb, closeOrder, createOrder, encryptSecret, getOrder, markPaid, Order, ordersByStatus,
  purgeStale, removeFile, reservedSlots, sessionStore, updateOrder, userOrders,
} from './db';
import { assertPublicHost, downloadVideo, UserError } from './media';
import { findPayment, isValidAddress, merchant, newReference, solanaPayUri, toSol } from './solana';
import { isRunning, onStreamEvent, restartStream, resumeStreams, shutdownStreams, startStream, stopStream } from './streamer';

interface Session {
  orderId?: number; // order being set up
  edit?: { orderId: number; what: 'video' | 'rtmp' | 'key'; url?: string };
}
type Ctx = Context & { session: Session };

const PAYMENT_WINDOW_MS = 15 * 60_000;
const POLL_MS = 5000;
const TG_LIMIT = 20 * 1024 * 1024;

const bot = new Telegraf<Ctx>(config.botToken);
const busy = new Set<number>();          // users with a download in progress
const pollers = new Map<number, NodeJS.Timeout>();
const checking = new Set<number>();

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const send = (chatId: number, text: string, extra: object = {}) =>
  bot.telegram.sendMessage(chatId, text, extra).catch((e) => console.warn(`[notify] ${(e as Error).message}`));

// Private chats only: stream keys must never be typed into a group.
bot.use(async (ctx, next) => {
  if (ctx.chat?.type === 'private') await next();
});
bot.use(session({ store: sessionStore, defaultSession: (): Session => ({}) }));

/* ---------- prompts ---------- */
const askMedia = `🎬 Send your vertical MP4:\n• upload it here (under 20 MB), or\n• paste a direct .mp4 / Dropbox / Google Drive link (up to ${Math.round(config.maxVideoBytes / 1048576)} MB).`;
const askCa = '🪙 Send your Pump.fun token contract address (CA) for a live Token Card overlay.';
const askRtmp = '📡 Send your Pump.fun RTMP URL (starts with rtmps:// or rtmp://).';
const askKey = '🔑 Now send your stream key. I will delete your message right after reading it.';
const skipCa = Markup.inlineKeyboard([Markup.button.callback('Skip Overlay', 'skip_ca')]);

const packageKeyboard = Markup.inlineKeyboard(
  (Object.keys(PACKAGES) as PackageId[]).map((id) => [
    Markup.button.callback(`${PACKAGES[id].label} — ${toSol(PACKAGES[id].lamports)} SOL`, `pkg:${id}`),
  ]),
);

const welcomeText =
  'WELCOME TO PUMPSTREAM. Turn your token into a live promotion!\\n\\n' +
  '• Video streaming to your Pump.fun token page\\n' +
  '• Live token stats displayed over your video\\n' +
  '• Easy stream management\\n' +
  '• Secure Solana payments\\n' +
  '• Stream and payment tracking\\n\\n' +
  'We will never ask for your seed phrase or private key.';

const homeKeyboard = Markup.inlineKeyboard([
  [Markup.button.callback('Start a New Stream', 'home:new'), Markup.button.callback('My Streams', 'home:streams')],
  [Markup.button.callback('View Packages', 'home:packages'), Markup.button.callback('Help', 'home:help')],
]);

async function editPanel(ctx: Ctx, text: string, keyboard?: ReturnType<typeof Markup.inlineKeyboard>): Promise<void> {
  try {
    await ctx.editMessageText(text, keyboard);
  } catch (error) {
    const message = (error as Error).message ?? '';
    if (!message.includes('message is not modified')) throw error;
  }
}

bot.start(async (ctx) => {
  ctx.session = {};
  await ctx.reply(welcomeText, homeKeyboard);
});

bot.action('home:new', async (ctx) => {
  await ctx.answerCbQuery();
  ctx.session.edit = undefined;
  await editPanel(ctx, 'NEW STREAM\\n\\nChoose your streaming duration to continue. Token details, creator verification, content and payment follow.', packageKeyboard);
});

bot.action('home:packages', async (ctx) => {
  await ctx.answerCbQuery();
  await editPanel(ctx, 'AVAILABLE STREAMING PACKAGES\\n\\nChoose a duration to view the current offer.', packageKeyboard);
});

bot.action('home:help', async (ctx) => {
  await ctx.answerCbQuery();
  await editPanel(
    ctx,
    'PUMPSTREAM HELP\\n\\n' +
      'Start a New Stream to begin setup. You will be guided through duration, token details, creator verification, content and payment.\\n\\n' +
      'Use /cancel to stop an unfinished setup. My Streams opens your stream dashboard.\\n\\n' +
      'PumpStream will never ask for your seed phrase or private key.',
    Markup.inlineKeyboard([[Markup.button.callback('‹ Back to Home', 'home:back')]]),
  );
});

bot.action('home:back', async (ctx) => {
  await ctx.answerCbQuery();
  await editPanel(ctx, welcomeText, homeKeyboard);
});

bot.action('home:streams', async (ctx) => {
  await ctx.answerCbQuery();
  const orders = userOrders(ctx.from.id);
  if (!orders.length) return editPanel(ctx, "MY STREAMS\\n\\nYou haven't run any streams yet.", Markup.inlineKeyboard([
    [Markup.button.callback('Start a New Stream', 'home:new')],
    [Markup.button.callback('‹ Back to Home', 'home:back')],
  ]));
  await editPanel(ctx, 'MY STREAMS\\n\\n' + orders.map(card).join('\\n\\n'), Markup.inlineKeyboard([
    ...orders.map(order => [Markup.button.callback('Manage #' + order.id, 'view:' + order.id)]),
    [Markup.button.callback('‹ Back to Home', 'home:back')],
  ]));
});

function draft(ctx: Ctx): Order | undefined {
  const order = ctx.session.orderId ? getOrder(ctx.session.orderId) : undefined;
  return order?.status === 'DRAFT' && order.user_id === ctx.from?.id ? order : undefined;
}

function owned(ctx: Ctx, id: number): Order | undefined {
  const order = getOrder(id);
  return order && order.user_id === ctx.from?.id ? order : undefined;
}

/* ---------- media ---------- */
/** Downloads run in the background so long files do not hit Telegraf's handler timeout. */
function receiveVideo(ctx: Ctx, orderId: number, getUrl: () => Promise<string>, swap: boolean): void {
  const userId = ctx.from!.id;
  const chatId = ctx.chat!.id;
  if (busy.has(userId)) {
    void send(chatId, 'Still processing your previous video, one moment.');
    return;
  }
  busy.add(userId);
  void (async () => {
    await send(chatId, '⏳ Downloading and checking your video...');
    const video = await downloadVideo(await getUrl(), orderId);
    const order = getOrder(orderId);
    const stillWanted = order && (swap ? ['PAID', 'STREAMING'].includes(order.status) : order.status === 'DRAFT');
    if (!stillWanted) return removeFile(video.path);

    const old = order.video_path;
    updateOrder(orderId, { video_path: video.path, has_audio: video.hasAudio ? 1 : 0 });
    if (swap) {
      if (isRunning(orderId)) restartStream(orderId);
      removeFile(old);
      await send(chatId, `✅ Video updated for order #${orderId}.`);
    } else {
      removeFile(old);
      const note = video.hasAudio ? '' : ' (no audio track found, so a silent one will be added)';
      if (order.step === 'media') {
        updateOrder(orderId, { step: 'ca' });
        await send(chatId, `✅ Video accepted${note}.\n\n${askCa}`, skipCa);
      } else {
        await send(chatId, `✅ Video replaced${note}.`);
      }
    }
  })()
    .catch((err) => {
      if (!(err instanceof UserError)) console.error('[media]', (err as Error).message);
      return send(chatId, `❌ ${err instanceof UserError ? err.message : 'Could not process that video.'}`);
    })
    .finally(() => busy.delete(userId));
}

async function handleUpload(ctx: Ctx, file: { file_id: string; file_size?: number; mime_type?: string }) {
  const swap = ctx.session.edit?.what === 'video';
  const orderId = swap ? ctx.session.edit!.orderId : draft(ctx)?.id;
  if (!orderId || !owned(ctx, orderId)) return ctx.reply('Use /start to create an order first.');
  if (file.mime_type && file.mime_type !== 'video/mp4') return ctx.reply('Please send an MP4 video.');
  if ((file.file_size ?? 0) > TG_LIMIT) return ctx.reply('That file is over 20 MB. Paste a download link instead.');
  if (swap) ctx.session.edit = undefined;
  receiveVideo(ctx, orderId, async () => (await ctx.telegram.getFileLink(file.file_id)).toString(), swap);
}

bot.on(message('video'), (ctx) => handleUpload(ctx, ctx.message.video));
bot.on(message('document'), (ctx) => handleUpload(ctx, ctx.message.document));

/* ---------- RTMP input ---------- */
async function validRtmpUrl(text: string): Promise<string> {
  if (!/^rtmps?:\/\/[^\s]+$/i.test(text)) throw new UserError('The URL must start with rtmps:// or rtmp://.');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new UserError('That RTMP URL is not valid.');
  }
  await assertPublicHost(url.hostname);
  return text;
}

function validKey(text: string): string {
  if (!/^[\w\-.?=&%:~+]{4,512}$/.test(text)) throw new UserError('That does not look like a stream key.');
  return text;
}

const deleteSecretMessage = (ctx: Ctx) =>
  ctx.deleteMessage().catch(() => ctx.reply('Please delete your stream key message manually.'));

/* ---------- dashboard ---------- */
function describe(o: Order): string {
  if (o.status === 'AWAITING_PAYMENT') return `awaiting payment (${toSol(o.price_lamports)} SOL)`;
  if (!o.expires_at) return isRunning(o.id) ? 'connecting...' : 'paid, not started';
  const s = Math.max(0, Math.floor((o.expires_at - Date.now()) / 1000));
  return `🔴 ${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s remaining`;
}

function dashboardKeyboard(o: Order) {
  const b = Markup.button.callback;
  if (o.status === 'AWAITING_PAYMENT') {
    return Markup.inlineKeyboard([[b('✅ Verify Payment', `verify:${o.id}`), b('Cancel', `cancel:${o.id}`)]]);
  }
  return Markup.inlineKeyboard([
    [b('🔄 Refresh', `view:${o.id}`), ...(isRunning(o.id) ? [] : [b('▶️ Start', `go:${o.id}`)])],
    [b('🎬 Swap Video', `swap:${o.id}`), b('📡 Change RTMP', `rtmp:${o.id}`)],
    [b('🛑 Stop Stream Early', `stop:${o.id}`)],
  ]);
}

const card = (o: Order) =>
  `Order #${o.id} — ${PACKAGES[o.package_id]?.label ?? o.package_id}\nStatus: ${describe(o)}`;

bot.command('my_streams', async (ctx) => {
  const orders = userOrders(ctx.from.id);
  if (!orders.length) return ctx.reply('You have no active streams. Use /start to book one.');
  for (const o of orders) await ctx.reply(card(o), dashboardKeyboard(o));
});

bot.command('cancel', async (ctx) => {
  const order = draft(ctx);
  if (order) closeOrder(order.id, 'CANCELLED');
  ctx.session = {};
  await ctx.reply('Cancelled. Paid streams are not affected.');
});

bot.command('stats', async (ctx) => {
  if (ctx.from.id !== config.adminId) return;
  const s = adminStats();
  const active = ordersByStatus('PAID', 'STREAMING')
    .map((o) => `#${o.id} user ${o.user_id}: ${describe(o)}`).join('\n') || 'none';
  await ctx.reply(
    `📊 Paid orders: ${s.paidOrders}\nRevenue: ${(s.revenueLamports / LAMPORTS).toFixed(3)} SOL\n` +
    `Slots: ${reservedSlots()}/${config.maxStreams}\n` +
    `${s.counts.map((c) => `${c.status}: ${c.n}`).join('\n')}\n\nActive:\n${active}`.slice(0, 3800),
  );
});

/* ---------- text input ---------- */
bot.on(message('text'), async (ctx) => {
  const text = ctx.message.text.trim();
  if (text.startsWith('/')) return;
  try {
    const edit = ctx.session.edit;
    if (edit) {
      const order = owned(ctx, edit.orderId);
      if (!order || !['PAID', 'STREAMING'].includes(order.status)) {
        ctx.session.edit = undefined;
        return await ctx.reply('That order is no longer active.');
      }
      if (edit.what === 'video') {
        ctx.session.edit = undefined;
        return receiveVideo(ctx, order.id, async () => text, true);
      }
      if (edit.what === 'rtmp') {
        ctx.session.edit = { ...edit, what: 'key', url: await validRtmpUrl(text) };
        return await ctx.reply(askKey);
      }
      await deleteSecretMessage(ctx);
      updateOrder(order.id, { rtmp_url: edit.url, stream_key_enc: encryptSecret(validKey(text)) });
      ctx.session.edit = undefined;
      restartStream(order.id);
      return await ctx.reply('✅ RTMP details updated. Reconnecting.');
    }

    const order = draft(ctx);
    if (!order) return await ctx.reply('Use /start to book a stream or /my_streams to manage one.');
    switch (order.step) {
      case 'media':
        return receiveVideo(ctx, order.id, async () => text, false);
      case 'ca':
        if (!isValidAddress(text)) return await ctx.reply('That is not a valid Solana address.', skipCa);
        updateOrder(order.id, { token_ca: text, step: 'rtmp' });
        return await ctx.reply(askRtmp);
      case 'rtmp':
        updateOrder(order.id, { rtmp_url: await validRtmpUrl(text), step: 'key' });
        return await ctx.reply(askKey);
      case 'key':
        await deleteSecretMessage(ctx);
        updateOrder(order.id, { stream_key_enc: encryptSecret(validKey(text)) });
        return await invoice(ctx, order.id);
    }
  } catch (err) {
    if (!(err instanceof UserError)) throw err;
    await ctx.reply(`❌ ${err.message}`);
  }
});

bot.action('skip_ca', async (ctx) => {
  await ctx.answerCbQuery();
  const order = draft(ctx);
  if (order?.step !== 'ca') return;
  updateOrder(order.id, { step: 'rtmp' });
  await ctx.reply(askRtmp);
});

/* ---------- payment ---------- */
async function invoice(ctx: Ctx, orderId: number): Promise<void> {
  if (reservedSlots() >= config.maxStreams) {
    await ctx.reply('All slots filled up while you were setting up. Send your stream key again later. Do not pay yet.');
    return;
  }
  const reference = newReference();
  updateOrder(orderId, {
    reference, status: 'AWAITING_PAYMENT', step: 'done', payment_deadline: Date.now() + PAYMENT_WINDOW_MS,
  });
  ctx.session.orderId = undefined;
  const order = getOrder(orderId)!;
  const uri = solanaPayUri(order.price_lamports, reference);
  await ctx.replyWithPhoto(
    { source: await QRCode.toBuffer(uri, { width: 512, margin: 2 }) },
    {
      parse_mode: 'HTML',
      caption:
        `💳 Order #${order.id}\nAmount: <b>${toSol(order.price_lamports)} SOL</b>\n` +
        `Wallet: <code>${merchant.toBase58()}</code>\n\n` +
        `Scan the QR with your wallet, or copy this Solana Pay link:\n<code>${esc(uri)}</code>\n\n` +
        '⚠️ Pay with the QR or link. A manual transfer to the wallet cannot be matched to your order. ' +
        'I check automatically for 15 minutes.',
      ...dashboardKeyboard(order),
    },
  );
  poll(order.id);
}

/** Returns true when this call is the one that confirmed the payment. */
async function checkPayment(orderId: number): Promise<boolean> {
  const order = getOrder(orderId);
  if (order?.status !== 'AWAITING_PAYMENT' || !order.reference || checking.has(orderId)) return false;
  checking.add(orderId);
  try {
    const signature = await findPayment(order.reference, order.price_lamports);
    if (!signature || !markPaid(orderId, signature)) return false;
    clearInterval(pollers.get(orderId));
    pollers.delete(orderId);
    await send(order.chat_id, `✅ Payment received for order #${orderId}. Starting your stream...`);
    startStream(orderId);
    return true;
  } finally {
    checking.delete(orderId);
  }
}

function poll(orderId: number): void {
  if (pollers.has(orderId)) return;
  pollers.set(orderId, setInterval(() => {
    const order = getOrder(orderId);
    if (order?.status !== 'AWAITING_PAYMENT' || Date.now() > (order.payment_deadline ?? 0)) {
      clearInterval(pollers.get(orderId));
      pollers.delete(orderId);
      return;
    }
    checkPayment(orderId).catch((e) => console.warn(`[pay ${orderId}] ${(e as Error).message}`));
  }, POLL_MS));
}

bot.action(/^verify:(\d+)$/, async (ctx) => {
  const order = owned(ctx, Number(ctx.match[1]));
  if (!order) return ctx.answerCbQuery('Order not found.');
  if (order.status !== 'AWAITING_PAYMENT') return ctx.answerCbQuery(`Order is ${order.status.toLowerCase()}.`);
  try {
    const paid = await checkPayment(order.id);
    await ctx.answerCbQuery(paid ? 'Payment confirmed!' : 'No confirmed payment yet. Try again shortly.');
  } catch (e) {
    console.warn(`[verify ${order.id}] ${(e as Error).message}`);
    await ctx.answerCbQuery('Solana network is busy. Try again.');
  }
});

/* ---------- dashboard actions ---------- */
bot.action(/^(view|go|swap|rtmp|stop|stopok|cancel):(\d+)$/, async (ctx) => {
  const [, action, id] = ctx.match;
  const order = owned(ctx, Number(id));
  await ctx.answerCbQuery();
  if (!order) return;

  if (action === 'cancel') {
    if (order.status !== 'AWAITING_PAYMENT') return;
    // Check the chain first so a payment already sent is not thrown away.
    const paid = await checkPayment(order.id).catch(() => null);
    if (paid === null) return ctx.reply('Could not reach Solana to check for a payment. Try again shortly.');
    if (paid) return;
    if (getOrder(order.id)!.status !== 'AWAITING_PAYMENT' || checking.has(order.id)) return;
    closeOrder(order.id, 'CANCELLED');
    return ctx.reply(`Order #${order.id} cancelled.`);
  }
  if (!['PAID', 'STREAMING'].includes(order.status)) return ctx.reply('That order is no longer active.');

  switch (action) {
    case 'view':
      return ctx.reply(card(order), dashboardKeyboard(order));
    case 'go':
      startStream(order.id);
      return ctx.reply(`Starting order #${order.id}...`);
    case 'swap':
      ctx.session.edit = { orderId: order.id, what: 'video' };
      return ctx.reply(`${askMedia}\n\nThe stream restarts for a few seconds when the new video is ready. /cancel to abort.`);
    case 'rtmp':
      ctx.session.edit = { orderId: order.id, what: 'rtmp' };
      return ctx.reply(`${askRtmp} /cancel to abort.`);
    case 'stop':
      return ctx.reply(
        `Stop order #${order.id}? Unused time is lost and there is no automatic refund.`,
        Markup.inlineKeyboard([Markup.button.callback('Yes, stop it', `stopok:${order.id}`)]),
      );
    case 'stopok':
      stopStream(order.id);
      closeOrder(order.id, 'STOPPED');
      return ctx.reply(`🛑 Order #${order.id} stopped and files deleted.`);
  }
});

bot.catch((err) => console.error('[bot]', (err as Error).message));

/* ---------- boot ---------- */
async function main(): Promise<void> {
  onStreamEvent((order, text) => {
    void send(order.chat_id, text);
    if (text.startsWith('⚠️')) void send(config.adminId, `[admin] ${text}`);
  });
  purgeStale();
  setInterval(purgeStale, 3600_000);
  resumeStreams();
  for (const order of ordersByStatus('AWAITING_PAYMENT')) {
    // One check even if the window closed while we were offline.
    void checkPayment(order.id).catch(() => {});
    poll(order.id);
  }

  const shutdown = (signal: string) => {
    try { bot.stop(signal); } catch { /* not launched yet */ }
    shutdownStreams(); // order state stays in SQLite, so streams resume on next boot
    closeDb();
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  await bot.telegram.setMyCommands([
    { command: 'start', description: 'Book a stream' },
    { command: 'my_streams', description: 'Manage your streams' },
    { command: 'cancel', description: 'Cancel the current step' },
  ]);
  console.log('PumpStreamBot is running');
  await bot.launch();
}

main().catch((err) => {
  console.error('Fatal:', (err as Error).message);
  process.exit(1);
});
