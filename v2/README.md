# PumpStream V2 — Stage 1

Stage 1 includes the PostgreSQL schema, order/payment/stream state machines, and unit tests.

## Defaults used for this draft
- Wallet signatures establish creator ownership. RTMP credentials prove possession only.
- Confirmed payment followed by unrecoverable startup failure defaults to a full refund.
- Underpayment top-ups are accepted only before the original 15-minute invoice expiry.
- Only confirmed live time is billable; reconnect downtime does not consume purchased time.

## Requirements
Node.js 20+, npm 10+, PostgreSQL 15+.

## Run
```bash
npm install
npm test
cp .env.example .env
docker compose up -d postgres
npm run db:migrate
```

The unit tests do not require PostgreSQL. The migration runner applies sorted SQL files once and records them in `schema_migrations`.

## Scope exclusions
No Telegram handlers, Solana RPC watcher, wallet provider integration, FFmpeg, Pump.fun API integration, dashboard, or deployment in Stage 1.

Never store private keys, seed phrases, or RTMP stream keys in this database. Payment confirmation must use a database transaction, row locks, and an outbox event written in the same transaction. Provider webhooks are signals, not proof of payment.
