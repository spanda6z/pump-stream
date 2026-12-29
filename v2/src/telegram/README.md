# Telegram V2 adapter

Isolated Telegraf adapter; start as a separate V2 process. It does not import or
replace the legacy root bot.

Current routes: /start, /my_streams, /cancel, stream list and detail callbacks.
Wizard sessions use PostgreSQL fsm_sessions with optimistic version checks.
Telegram identities are resolved server-side to internal UUIDs. Non-private
messages receive a private-chat reminder.

New-order setup intentionally does not create an order yet. Token lookup, RTMP
collection, media upload, moderation, quote confirmation, invoice creation and
live controls require provider integrations and approved copy. Do not collect
RTMP credentials until encrypted persistence, secret-store handling, message
deletion and log redaction are wired end-to-end.

Do not run this adapter against production until a separate V2 bot token,
database and deployment have been configured and reviewed.
