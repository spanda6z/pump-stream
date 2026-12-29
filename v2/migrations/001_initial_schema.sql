CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE user_status AS ENUM ('active','blocked','deleted');
CREATE TYPE order_status AS ENUM ('draft','awaiting_token_confirmation','awaiting_creator_verification','awaiting_content','awaiting_moderation','awaiting_quote_confirmation','awaiting_payment','payment_confirming','queued','starting','live','paused','stopping','completed','cancelled','expired','failed','refund_pending','refunded');
CREATE TYPE payment_status AS ENUM ('pending','partial','detected','confirmed','overpaid','expired','refund_pending','refunded','failed');
CREATE TYPE stream_status AS ENUM ('scheduled','preflight','starting','live','reconnecting','paused','stopping','completed','stopped','failed');
CREATE TYPE content_status AS ENUM ('uploaded','processing','approved','rejected','failed');
CREATE TYPE refund_status AS ENUM ('requested','pending','submitted','confirmed','failed','cancelled');

CREATE TABLE users (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), telegram_id BIGINT NOT NULL UNIQUE,
 username TEXT, display_name TEXT, status user_status NOT NULL DEFAULT 'active',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE tokens (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), mint_address TEXT NOT NULL UNIQUE,
 name TEXT, ticker TEXT, creator_wallet TEXT, metadata JSONB NOT NULL DEFAULT '{}',
 metadata_source TEXT, last_fetched_at TIMESTAMPTZ,
 submitted_by UUID NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE orders (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id),
 token_id UUID NOT NULL REFERENCES tokens(id), source_order_id UUID REFERENCES orders(id),
 status order_status NOT NULL DEFAULT 'draft',
 duration_seconds INTEGER NOT NULL CHECK(duration_seconds IN (3600,10800,21600,86400)),
 quoted_amount_lamports BIGINT CHECK(quoted_amount_lamports > 0),
 quote_currency TEXT NOT NULL DEFAULT 'SOL' CHECK(quote_currency='SOL'),
 quote_expires_at TIMESTAMPTZ, creator_wallet TEXT, creator_verified_at TIMESTAMPTZ,
 creator_verification_method TEXT CHECK(creator_verification_method IS NULL OR creator_verification_method IN ('wallet_signature','rtmp_credential_possession')),
 confirmed_content_asset_id UUID, idempotency_key UUID NOT NULL DEFAULT gen_random_uuid(),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(user_id,idempotency_key)
);
CREATE TABLE content_assets (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id),
 order_id UUID NOT NULL REFERENCES orders(id), status content_status NOT NULL DEFAULT 'uploaded',
 storage_key TEXT NOT NULL, original_filename TEXT, mime_type TEXT,
 file_size_bytes BIGINT CHECK(file_size_bytes >= 0), duration_seconds NUMERIC(10,2),
 sha256 TEXT, moderation_provider TEXT, moderation_result JSONB NOT NULL DEFAULT '{}',
 moderation_reason TEXT, approved_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(id,order_id,user_id)
);
ALTER TABLE orders ADD CONSTRAINT orders_content_asset_fk
 FOREIGN KEY(confirmed_content_asset_id,id,user_id)
 REFERENCES content_assets(id,order_id,user_id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE payments (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
 status payment_status NOT NULL DEFAULT 'pending', custody_provider TEXT NOT NULL,
 provider_deposit_id TEXT NOT NULL UNIQUE, deposit_address TEXT NOT NULL UNIQUE,
 expected_amount_lamports BIGINT NOT NULL CHECK(expected_amount_lamports > 0),
 received_amount_lamports BIGINT NOT NULL DEFAULT 0 CHECK(received_amount_lamports >= 0),
 expires_at TIMESTAMPTZ NOT NULL, detected_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE payment_transactions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), payment_id UUID NOT NULL REFERENCES payments(id),
 signature TEXT NOT NULL UNIQUE, amount_lamports BIGINT NOT NULL CHECK(amount_lamports > 0),
 slot BIGINT, confirmation_status TEXT NOT NULL, block_time TIMESTAMPTZ,
 observed_at TIMESTAMPTZ NOT NULL DEFAULT now(), confirmed_at TIMESTAMPTZ,
 raw_reference JSONB NOT NULL DEFAULT '{}'
);
CREATE TABLE streams (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
 status stream_status NOT NULL DEFAULT 'scheduled', worker_id TEXT, token_page_url TEXT,
 started_at TIMESTAMPTZ, ended_at TIMESTAMPTZ, last_heartbeat_at TIMESTAMPTZ,
 purchased_seconds INTEGER NOT NULL CHECK(purchased_seconds > 0),
 live_seconds INTEGER NOT NULL DEFAULT 0 CHECK(live_seconds >= 0),
 downtime_seconds INTEGER NOT NULL DEFAULT 0 CHECK(downtime_seconds >= 0),
 remaining_seconds INTEGER NOT NULL CHECK(remaining_seconds >= 0),
 reconnect_attempts INTEGER NOT NULL DEFAULT 0, stop_reason TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE stream_events (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), stream_id UUID NOT NULL REFERENCES streams(id),
 event_type TEXT NOT NULL, occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 duration_seconds INTEGER, details JSONB NOT NULL DEFAULT '{}'
);
CREATE TABLE refunds (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), payment_id UUID NOT NULL REFERENCES payments(id),
 status refund_status NOT NULL DEFAULT 'requested', amount_lamports BIGINT NOT NULL CHECK(amount_lamports > 0),
 custody_provider_ref TEXT, destination_wallet TEXT NOT NULL, transaction_signature TEXT UNIQUE,
 reason TEXT, requested_at TIMESTAMPTZ NOT NULL DEFAULT now(), completed_at TIMESTAMPTZ
);
CREATE TABLE order_events (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES orders(id),
 previous_status order_status, new_status order_status NOT NULL, reason TEXT,
 actor_type TEXT NOT NULL, actor_id TEXT, occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 metadata JSONB NOT NULL DEFAULT '{}'
);
CREATE TABLE fsm_sessions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL UNIQUE REFERENCES users(id),
 state TEXT NOT NULL, context JSONB NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1,
 expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE verification_challenges (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id),
 order_id UUID NOT NULL REFERENCES orders(id), expected_wallet TEXT NOT NULL,
 nonce_hash TEXT NOT NULL UNIQUE, message_hash TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
 consumed_at TIMESTAMPTZ, attempt_count INTEGER NOT NULL DEFAULT 0,
 verification_method TEXT NOT NULL DEFAULT 'wallet_signature' CHECK(verification_method='wallet_signature'),
 verified_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX verification_challenges_expiry_idx ON verification_challenges(expires_at) WHERE consumed_at IS NULL;
CREATE TABLE system_controls (
 control_key TEXT PRIMARY KEY, enabled BOOLEAN NOT NULL, reason TEXT,
 changed_by TEXT NOT NULL, changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO system_controls(control_key,enabled,reason,changed_by)
VALUES('streaming_enabled',TRUE,'Initial configuration','system');
CREATE TABLE audit_logs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), actor_type TEXT NOT NULL, actor_id TEXT,
 action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id UUID, request_id TEXT,
 ip_address INET, details JSONB NOT NULL DEFAULT '{}', occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE outbox_events (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), event_type TEXT NOT NULL,
 aggregate_type TEXT NOT NULL, aggregate_id UUID NOT NULL, payload JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), published_at TIMESTAMPTZ,
 attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX orders_user_created_idx ON orders(user_id,created_at DESC);
CREATE INDEX orders_status_idx ON orders(status);
CREATE INDEX payments_status_expiry_idx ON payments(status,expires_at);
CREATE INDEX payment_transactions_payment_idx ON payment_transactions(payment_id);
CREATE INDEX streams_status_heartbeat_idx ON streams(status,last_heartbeat_at);
CREATE INDEX stream_events_stream_time_idx ON stream_events(stream_id,occurred_at DESC);
CREATE INDEX refunds_payment_idx ON refunds(payment_id);
CREATE INDEX order_events_order_time_idx ON order_events(order_id,occurred_at DESC);
CREATE INDEX audit_logs_entity_idx ON audit_logs(entity_type,entity_id,occurred_at DESC);
CREATE INDEX fsm_sessions_expiry_idx ON fsm_sessions(expires_at);
CREATE INDEX outbox_unpublished_idx ON outbox_events(created_at) WHERE published_at IS NULL;
