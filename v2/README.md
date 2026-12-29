# PumpStream V2 — staged rebuild

## Current specification

The current source of truth is the user's seven-section PumpStream specification:
Pump.fun is the sole token-data source; creator ownership is verified with a
single-use, expiring Ed25519 wallet-signature challenge; RTMP credentials, when
required for broadcasting, are a separate secret and never prove ownership.
Do not assume undocumented Pump.fun livestream or RTMP behavior.

## Rebuild status

- **Stage 1 — schema and state machine:** existing PostgreSQL domain schema and
  order/payment/stream state machines are being aligned with the current
  specification. The order FSM now gates content on creator-wallet verification.
- **Stage 2 — in progress:** the Pump.fun-only HTTP client and token lookup
  are integrated into the V2 wizard. Token metadata is persisted with the
  Pump.fun creator wallet, and the wizard now issues a ten-minute, single-use
  Ed25519 challenge before creating a priced order. The challenge is bound to
  the token mint and expected creator wallet; a successful signature is stored
  for the later order-creation step. RTMP credentials remain a separate
  broadcasting credential and are not accepted as creator proof.
- **Stages 3–5:** not yet rebuilt to the current specification. Payment,
  content moderation, streaming, overlay, dashboard and admin flows are not
  complete or production-ready.
- **TODO:** call the verified-challenge handoff from the future order-creation
  flow, add database-backed challenge lifecycle tests, and run typecheck and
  the full test suite in the target environment.
- **TODO:** before implementing any streaming step, obtain the user's
  confirmation of Pump.fun's third-party RTMP rules and credential issuance.

## Run locally

```bash
npm install
npm test
cp .env.example .env
docker compose up -d postgres
npm run db:migrate
```

Tests and migrations must be run in the target environment before claiming
verification. No production deployment is implied by commits to main.
