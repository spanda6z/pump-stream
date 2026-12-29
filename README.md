# PumpStreamBot

## Run
    cp .env.example .env      # fill in the values
    docker compose up -d --build
    docker compose logs -f

Without Docker (needs ffmpeg and DejaVu fonts): `npm install && npm run typecheck && npm start`

## Before charging customers
1. `npm install && npm run typecheck`, then commit the generated package-lock.json.
2. Buy a stream yourself (1.5 SOL, from a second wallet to your merchant wallet) with a real Pump.fun stream key.
3. Watch CPU with several streams and set MAX_CONCURRENT_STREAMS to match (about 1 core each).

## Behaviour to know
- Paid time starts when the first frames are sent, not at payment.
- After that, time runs on the wall clock, including server downtime or a rejected key.
- Refunds are manual. A second or late payment on a closed order is not handled automatically.
- Unpaid orders expire after 24 hours. Auto-checking lasts 15 minutes; the Verify button works until expiry.
- Stream keys are encrypted in SQLite and redacted from logs, but visible in the host process list
  while FFmpeg runs. Do not share the server.
- Run exactly one instance per database.
- You are responsible for what customers broadcast and for following Pump.fun's rules.
