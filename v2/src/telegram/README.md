# Telegram adapter

The V2 Telegram adapter is private-chat-only and uses PostgreSQL-backed wizard sessions. It provides `/start`, `/my_streams`, `/cancel`, user-scoped stream listing and stream detail reads.

## Payment invoice handler

`registerPaymentHandler(bot, pool, provider)` is an optional handler registration for an already-created order in `awaiting_payment`. It:
- checks the Telegram user is active and owns the order;
- checks the quote has not expired;
- requests an idempotent, per-order deposit address from the injected managed-custody adapter;
- displays the fixed 1 SOL amount, deposit address and 15-minute invoice expiry.

Register it from the application composition root only after a production custody provider is configured. The handler does not scan Solana, confirm transfers, issue refunds, or mark an order paid. Those operations remain the responsibility of the payment monitor and reconciliation service. No custody private keys or seed phrases belong in this application.

## Stage 8 token lookup wizard

The `registerNewStreamWizard` adapter now handles the Start a New Stream button,
accepts a Solana mint, validates the address, fetches public market metadata
through the existing DexScreener provider, and asks the user to confirm the
token. The lookup snapshot is stored in the PostgreSQL wizard session.

Confirming a token does not create an order or assert token ownership. RTMP
credential collection remains disabled until encrypted persistence, secret-store
integration, Telegram message deletion and log redaction are wired end-to-end.
The custom copy for later wizard steps remains a product input and has not been
invented in this stage.

## Stage 9 RTMP credential handoff

The wizard accepts an optional `PendingRtmpCredentialVault` implementation.
When supplied, confirming a token advances to the exact prompt:

> 📡 Send your Pump.fun RTMP URL (starts with rtmps:// or rtmp://).

The handler attempts to delete the Telegram message before validation or storage.
If deletion fails, it does not process or store the URL. It validates the scheme,
rejects embedded user-info and fragments, encrypts the URL with AES-256-GCM,
and sends only the encrypted envelope to the injected vault with a 15-minute
TTL. The wizard session stores only a boolean indicating that a credential is
pending, never the URL or ciphertext. `/cancel` and `/start` request pending
credential deletion.

The vault must implement the same encrypted-credential read/delete contract used
by the stream worker and a promotion operation from user-scoped pending storage
to stream-scoped storage. No concrete production vault adapter is included.
Without an injected vault, the RTMP step remains disabled. Do not enable it in
production until a managed secret-store adapter is configured and deletion,
TTL, access control, worker promotion and cleanup have been integration-tested.

## Integration gates

- The new-stream callback remains disabled until the custom token/verification copy and complete order wizard are supplied.
- Do not collect RTMP credentials until encrypted persistence, secret-store integration, deletion of the Telegram message, and log redaction are wired end-to-end.
- No QR image is rendered by this handler; it presents a copyable deposit address as text.
- Payment confirmation must come from the on-chain payment ledger, never from a Telegram callback.
- Keep the V2 bot token and database separate from the legacy production bot.
