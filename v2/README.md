# PumpStream V2 — Stages 1–3

Stage 1 provides the PostgreSQL schema and order/payment/stream state machines.
Stage 2 provides Solana mint validation and DexScreener public market metadata.
Operational verification is RTMP credential possession only: the Telegram flow
asks the user to send their Pump.fun RTMP URL (starting with `rtmps://` or
`rtmp://`). It does not claim to prove token ownership. RTMP URLs/keys are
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
