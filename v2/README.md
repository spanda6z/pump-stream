# PumpStream V2 — Stages 1–4

Stage 1 provides the PostgreSQL schema and order/payment/stream state machines.
Stage 2 provides Solana mint validation and DexScreener public market metadata.
Operational verification is RTMP credential possession only. The Telegram prompt
is exactly: **📡 Send your Pump.fun RTMP URL (starts with rtmps:// or rtmp://).**
It does not claim to prove token ownership. RTMP URLs/keys are
secrets and must be encrypted at rest, never logged, and deleted after streaming.

## Stage 3 payment foundation

- Fixed price: exactly 1 SOL (1,000,000,000 lamports), no hidden fee.
- Each order receives a unique managed-custody deposit address with a 15-minute
  invoice expiry. The provider adapter must be idempotent by order ID.
- Payment ledger records each confirmed transfer by unique transaction
  signature, accumulates partial deposits, classifies exact payment vs
  overpayment, and emits outbox events for downstream workers.
- A top-up is accepted only while the invoice remains open. A late transfer
  is marked for refund reconciliation and never queues the stream.
- Deposit private keys/seed phrases are never stored in the application
  database. The custody provider must hold them in its managed secret store;
  sweeping to treasury is tracked by opaque provider reference only.
- Invoice expiry is a worker task via `expireInvoices`. The on-chain observer
  must verify successful confirmed native-SOL transfers to the exact deposit
  address before calling `applyObservedTransfer`.

## Run

From this directory:

```bash
npm install
npm test
cp .env.example .env
docker compose up -d postgres
npm run db:migrate
```

## Not implemented / integration gates

No production custody-provider adapter, treasury sweep executor, Solana RPC
transaction scanner, Telegram payment UI, QR rendering, or refund signer is
included yet. These depend on choosing and configuring a custody provider and
its secret-management/sweep guarantees. No private keys or seed phrases belong
in this repository or database. The current stage is a payment domain and
ledger foundation, not a production-ready payment rail.

## Stage 4 streaming foundation

- FFmpeg transcodes media to FLV on stdout. The RTMP URL is not passed on the
  FFmpeg command line; a separate publisher adapter receives it in memory.
- Stream runner checks the admin kill switch, records RTMP connection only
  after the publisher handshake callback, and deletes the encrypted RTMP
  credential when the run exits (including failure).
- Overlay text supports price, market cap, holders and 24-hour volume, refreshed
  by a polling provider every 10 seconds. Missing fields render
  "Stats temporarily unavailable".
- Heartbeat accounting bills only intervals when status is live; reconnecting
  and paused intervals are recorded as downtime and do not consume paid time.
- The stream worker is designed to stop when remaining live time reaches zero.

## Stage 4 integration gates

A production RTMP publisher implementation, containerized FFmpeg worker,
media upload/transcode validation, actual token stats provider (including a
holder-count source), reconnect supervisor, Telegram live controls and end-to-end
worker tests remain to be integrated. DexScreener does not provide holder count
in the adapter currently, so the overlay must show the fallback for that field
until a suitable source is selected. No Pump.fun endpoint behavior is assumed.

## Stage 5 dashboard and admin foundation

- Adds user-scoped stream list/detail read models with bounded pagination, stream
  event history, payment status and confirmed transaction signatures. Queries are
  scoped by the internal user UUID, not a caller-supplied Telegram ID.
- Adds an admin overview for order/stream counts and live/downtime totals.
- Adds an audited streaming kill-switch control. Admin authorization is an
  injected server-side allowlist check; this module does not trust a Telegram
  identity or implement public admin HTTP routes.
- Adds indexes for dashboard stream ordering, payment history and recent audit
  events.

## Stage 5 integration gates

The read models and admin domain service are not a deployed dashboard or Telegram
handler. The application layer must resolve Telegram identity to an internal user
UUID, enforce session/CSRF protections for any web dashboard, inject a trusted
admin authorizer, and wire controls into the bot/worker. Stream stop/extend/
duplicate actions, dashboard authentication/UI, and end-to-end authorization
tests remain future integration work. No payment addresses or RTMP credentials
are exposed by the dashboard read models. Migration 005 has not been applied.

## Stage 6 runtime hardening

- The worker now checks the admin kill switch, payment status and order/stream
  lifecycle together under database row locks before claiming a stream.
- The claim is atomic, preventing two workers from both starting the same order.
- Order and stream states are advanced together on start, RTMP-live confirmation,
  completion and worker failure.
- Encrypted RTMP credentials are deleted in the worker cleanup path even when
  credential retrieval/decryption or FFmpeg startup fails.
- Adds unit tests for payment, lifecycle and kill-switch start gates.

These changes harden the worker contract but do not replace the missing production
RTMP publisher, custody provider, transaction scanner, or media validation pipeline.
The new tests have not been executed and no migration/deployment was performed.

## Stage 8 Telegram token wizard

The new-stream button now starts a private-chat token lookup flow. It validates
the Solana mint address, retrieves the public market snapshot through the
existing DexScreener adapter, and asks the user to confirm the mint. The
snapshot is held in the PostgreSQL wizard session. Token confirmation does not
prove ownership and does not create an order.

The flow intentionally stops before RTMP credential collection. That step must
not be enabled until encrypted persistence, secret-store handling, immediate
deletion of the Telegram message containing the credential, and log redaction
are connected end-to-end. Custom message copy for the remaining wizard steps
is still pending. Tests were added but have not been executed; no migration or
deployment was performed.

## Stage 9 RTMP credential handoff

The Telegram wizard now supports an optional managed-vault contract for the RTMP
credential step. When a vault is injected, the handler deletes the submitted
Telegram message before processing it, validates the RTMP(S) URL, encrypts it
with AES-256-GCM, and writes only the encrypted envelope to the vault with a
15-minute TTL. The wizard session never stores the URL or ciphertext. Failed
message deletion is fail-closed; `/cancel` and `/start` request pending-secret
cleanup. The exact requested RTMP prompt is used.

No concrete production vault adapter is included. RTMP collection stays disabled
unless the application injects a vault implementing pending storage, promotion
to stream-scoped storage, encrypted retrieval and deletion. Do not enable this
in production until the adapter's TTL, access controls, worker integration and
cleanup behavior are verified. Tests were added but have not been executed.
