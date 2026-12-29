# PumpStream V2 — Stage 1 and Stage 2

Stage 1 contains the PostgreSQL schema and order/payment/stream state machines.
Stage 2 adds Solana mint-address validation, DexScreener market metadata lookup,
and a one-time Ed25519 creator-wallet challenge flow.

## Stage 2 boundaries

- DexScreener is used only for public market/pair metadata (name, symbol, price,
  liquidity, market cap, FDV and volume). It is not treated as a source of token
  creator ownership.
- The creator wallet challenge can only be issued when `tokens.creator_wallet`
  has already been populated by a trusted creator-metadata resolver. No such
  Pump.fun resolver is assumed or implemented in this stage.
- A wallet signature proves control of the wallet whose address was bound into
  the challenge. The application must first establish that this address is the
  token's actual creator wallet using an approved authoritative source.
- Challenges expire after 10 minutes, bind user/order/mint/wallet, and can be
  consumed once. Signing is message-only; no transaction or private key is
  requested or stored.
- The exact signed message is stored with a SHA-256 digest and a hash of its
  nonce. Verification checks both integrity values before accepting the
  Ed25519 signature.

## Run

From this directory:

```bash
npm install
npm test
cp .env.example .env
docker compose up -d postgres
npm run db:migrate
```

## Not implemented

No Pump.fun creator attribution resolver, Pump.fun livestream/RTMP integration,
Telegram handlers, Solana payment watcher, deposit-wallet custody, FFmpeg worker,
moderation integration, or dashboard. Those require explicit provider decisions
and later stages. Never store seed phrases, private keys, or RTMP stream keys.
