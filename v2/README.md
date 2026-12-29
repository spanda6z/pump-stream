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
- **Stages 2–5:** not yet rebuilt to the current specification. Existing
  DexScreener lookup, RTMP-possession verification flow, payment/stream
  integrations, and Telegram wizard are legacy work and must not be described
  as compliant or production-ready.
- **TODO:** complete Stage 1 review and tests; then implement the Pump.fun client,
  token lookup and Ed25519 verification in Stage 2.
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
